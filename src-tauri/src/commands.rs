//! Tauri command layer: thin, typed handlers bridging the HUD/pet webviews
//! to the core services. All business rules live in the modules below.

use crate::agents::types::{AgentStreamEvent, PromptRequest};
use crate::agents::{AgentRegistry, ProviderSpec};
use crate::config::Config;
use crate::guard::{context_for_cli, FeedContext};
use crate::pets::PetInfo;
use crate::sensors::SensorState;
use crate::tasks::db::{Db, MessageRow, SessionRow};
use crate::tasks::reminders::Wake;
use serde::Serialize;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};

/* ------------------------------------------------------------------ */
/* Shared state                                                        */
/* ------------------------------------------------------------------ */

pub struct AppState {
    pub config: Mutex<Config>,
    pub db: Arc<Db>,
    pub registry: AgentRegistry,
    pub reminder_tx: OnceLock<Sender<Wake>>,
    pub tray_sleep: Mutex<Option<tauri::menu::CheckMenuItem<tauri::Wry>>>,
}

impl AppState {
    pub fn config_snapshot(&self) -> Config {
        self.config.lock().unwrap().clone()
    }
}

/* ------------------------------------------------------------------ */
/* Return shapes                                                       */
/* ------------------------------------------------------------------ */

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct ProviderConfigItem {
    pub id: String,
    pub enabled: bool,
    pub bin: String,
    pub adapter: String,
    pub model: String,
    pub models: Vec<String>,
    /// User overrides + dynamically detected models (merged, dedup by id).
    pub model_options: Vec<crate::agents::models::ModelOption>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct AppConfigView {
    pub path: String,
    pub schema_version: u64,
    pub active_pet: String,
    pub eye_tracking: bool,
    pub sleep: bool,
    pub agents_default: String,
    pub permission_mode: String,
    pub quick_actions: Vec<crate::config::QuickAction>,
    pub hotkey: String,
    pub github_proxy: String,
    pub mcp_enabled: bool,
    pub mcp_port: u16,
    pub providers: Vec<ProviderConfigItem>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ProviderPatch {
    pub id: String,
    pub enabled: bool,
    pub bin: String,
    #[serde(default)]
    pub model: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SettingsUpdate {
    pub active_pet: Option<String>,
    pub eye_tracking: Option<bool>,
    pub sleep: Option<bool>,
    pub hotkey: Option<String>,
    pub agents_default: Option<String>,
    pub github_proxy: Option<String>,
    pub mcp_enabled: Option<bool>,
    pub mcp_port: Option<u16>,
    pub providers: Option<Vec<ProviderPatch>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct ChatMessage {
    pub id: i64,
    pub session_id: String,
    pub role: String,
    pub content: String,
    pub attachments: Vec<String>,
    pub status: String,
    pub created_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct SessionInfo {
    pub id: String,
    pub provider: String,
    pub external_sid: Option<String>,
    pub cwd: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub messages: Vec<ChatMessage>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct PromptResult {
    pub session_id: String,
    pub external_sid: Option<String>,
    pub status: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct McpStatus {
    pub enabled: bool,
    pub running: bool,
    pub url: Option<String>,
    pub token_path: String,
    pub tools: Vec<String>,
}

/* ------------------------------------------------------------------ */
/* Provider spec resolution                                            */
/* ------------------------------------------------------------------ */

pub fn provider_spec(cfg: &Config, id: &str) -> Result<ProviderSpec, String> {
    let (bin, adapter, readonly_args, extra_args, args_template, enabled, model, models) =
        if id == "custom" {
            let c = cfg.custom_provider();
            (
                c.bin.clone(),
                c.adapter.clone(),
                vec![],
                vec![],
                c.args_template.clone(),
                c.enabled,
                c.model.clone(),
                c.models.clone(),
            )
        } else {
            let p = cfg
                .provider(id)
                .ok_or_else(|| format!("未知 Agent: {id}"))?;
            (
                p.bin.clone(),
                p.adapter.clone(),
                p.readonly_args.clone(),
                p.extra_args.clone(),
                vec![],
                p.enabled,
                p.model.clone(),
                p.models.clone(),
            )
        };
    if !enabled {
        return Err(format!("Agent `{id}` 已在 config.toml 中禁用"));
    }
    if bin.is_empty() {
        return Err(format!("Agent `{id}` 未配置命令"));
    }
    let bin_path = crate::pathenv::resolve_bin(&bin, &cfg.path_extra)
        .ok_or_else(|| format!("未找到 `{bin}` — 请运行 /doctor 检查 PATH"))?;
    let model = {
        let t = model.trim().to_string();
        if t.is_empty() { None } else { Some(t) }
    };
    Ok(ProviderSpec {
        id: id.to_string(),
        adapter: crate::agents::types::Adapter::parse(&adapter),
        bin,
        bin_path: Some(bin_path),
        readonly_args,
        extra_args,
        args_template,
        path_extra: cfg.path_extra.clone(),
        model,
        models,
    })
}

/* ------------------------------------------------------------------ */
/* Config / pets                                                       */
/* ------------------------------------------------------------------ */

fn build_config_view(app: &AppHandle, cfg: &Config) -> AppConfigView {
    let ui = crate::window::UiState::load();
    let sleep = app
        .try_state::<SensorState>()
        .map(|s| s.sleep.load(std::sync::atomic::Ordering::Relaxed))
        .unwrap_or(false);
    let providers = ["cc", "codex", "antigravity", "workbuddy"]
        .into_iter()
        .filter_map(|id| {
            cfg.provider(id).map(|p| ProviderConfigItem {
                id: id.to_string(),
                enabled: p.enabled,
                bin: p.bin.clone(),
                adapter: p.adapter.clone(),
                model: p.model.clone(),
                models: p.models.clone(),
                model_options: crate::agents::models::merged_model_options(id, &p.models),
            })
        })
        .collect();
    AppConfigView {
        path: crate::config::dirs().config.to_string_lossy().to_string(),
        schema_version: cfg.schema_version,
        active_pet: ui
            .active_pet
            .unwrap_or_else(|| cfg.general.active_pet.clone()),
        eye_tracking: cfg.general.eye_tracking,
        sleep,
        agents_default: cfg.agents.default.clone(),
        permission_mode: cfg.permission.mode.clone(),
        quick_actions: cfg.quick_actions(),
        hotkey: cfg.general.hotkey_toggle.clone(),
        github_proxy: cfg.updater.github_proxy.clone(),
        mcp_enabled: cfg.mcp.enabled,
        mcp_port: cfg.mcp.port,
        providers,
    }
}

#[tauri::command]
pub fn get_app_config(app: AppHandle, state: State<'_, Arc<AppState>>) -> AppConfigView {
    let cfg = state.config_snapshot();
    build_config_view(&app, &cfg)
}

#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    patch: SettingsUpdate,
) -> Result<AppConfigView, String> {
    let mut cfg = state.config.lock().unwrap();

    if let Some(pet_id) = &patch.active_pet {
        if let Some((manifest, origin)) = crate::pets::find_manifest(pet_id) {
            cfg.general.active_pet = pet_id.clone();
            let mut ui = crate::window::UiState::load();
            ui.active_pet = Some(pet_id.clone());
            ui.save();
            let _ = app.emit(
                "pet://set-pet",
                serde_json::json!({
                    "manifest": manifest,
                    "origin": origin,
                    "dir": serde_json::Value::Null,
                }),
            );
        } else {
            return Err(format!("未找到宠物皮肤: {pet_id}"));
        }
    }

    if let Some(eye) = patch.eye_tracking {
        cfg.general.eye_tracking = eye;
        if let Some(sensor) = app.try_state::<SensorState>() {
            sensor
                .eye_tracking
                .store(eye, std::sync::atomic::Ordering::Relaxed);
        }
    }

    if let Some(hotkey) = patch.hotkey {
        let trimmed = hotkey.trim().to_string();
        if !trimmed.is_empty() {
            cfg.general.hotkey_toggle = trimmed;
        }
    }

    if let Some(def_agent) = patch.agents_default {
        if !def_agent.trim().is_empty() {
            cfg.agents.default = def_agent.trim().to_string();
        }
    }

    if let Some(proxy) = patch.github_proxy {
        cfg.updater.github_proxy = proxy.trim().to_string();
    }

    if let Some(mcp_enabled) = patch.mcp_enabled {
        cfg.mcp.enabled = mcp_enabled;
    }

    if let Some(mcp_port) = patch.mcp_port {
        if mcp_port >= 1024 {
            cfg.mcp.port = mcp_port;
        } else {
            return Err("MCP 端口需在 1024..65535 之间".into());
        }
    }

    if let Some(provs) = patch.providers {
        for p in provs {
            let slot = match p.id.as_str() {
                "cc" => Some(&mut cfg.agents.providers.cc),
                "codex" => Some(&mut cfg.agents.providers.codex),
                "antigravity" => Some(&mut cfg.agents.providers.antigravity),
                "workbuddy" => Some(&mut cfg.agents.providers.workbuddy),
                _ => None,
            };
            if let Some(target) = slot {
                target.enabled = p.enabled;
                target.bin = p.bin.trim().to_string();
                target.model = p.model.trim().to_string();
            }
        }
    }

    crate::config::save_settings_to_file(&crate::config::dirs().config, &cfg)?;
    let snapshot = cfg.clone();
    drop(cfg);

    if let Some(sleep) = patch.sleep {
        crate::sensor_set_sleep(&app, sleep);
        if let Ok(guard) = state.tray_sleep.lock() {
            if let Some(item) = guard.as_ref() {
                let _ = item.set_checked(sleep);
            }
        }
    }

    Ok(build_config_view(&app, &snapshot))
}

/// Switch one provider's model from the HUD status bar / `/model` command and
/// persist it to config.toml (comment-preserving patch). Empty = CLI default.
#[tauri::command]
pub fn set_provider_model(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    provider_id: String,
    model: String,
) -> Result<AppConfigView, String> {
    let trimmed = model.trim().to_string();
    {
        let mut cfg = state.config.lock().unwrap();
        match provider_id.as_str() {
            "cc" => cfg.agents.providers.cc.model = trimmed,
            "codex" => cfg.agents.providers.codex.model = trimmed,
            "antigravity" => cfg.agents.providers.antigravity.model = trimmed,
            "workbuddy" => cfg.agents.providers.workbuddy.model = trimmed,
            "custom" => cfg.agents.providers.custom.model = trimmed,
            other => return Err(format!("未知 Agent: {other}")),
        }
        crate::config::save_settings_to_file(&crate::config::dirs().config, &cfg)?;
    }
    let snapshot = state.config_snapshot();
    Ok(build_config_view(&app, &snapshot))
}

#[tauri::command]
pub fn open_config_file() -> Result<(), String> {
    let path = &crate::config::dirs().config;
    if !path.exists() {
        let _ = crate::config::load_or_init();
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("打开 config.toml 失败: {e}"))?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd.exe")
            .args(["/C", "start", ""])
            .arg(path)
            .creation_flags(crate::agents::proc::CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("打开 config.toml 失败: {e}"))?;
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("打开 config.toml 失败: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn get_pets() -> Vec<PetInfo> {
    let mut all = crate::pets::builtin_info();
    all.extend(crate::pets::scan_user_pets());
    all
}

#[tauri::command]
pub fn set_active_pet(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    pet_id: String,
) -> Result<PetInfo, String> {
    let (manifest, origin) = crate::pets::find_manifest(&pet_id)
        .ok_or_else(|| format!("未找到宠物皮肤: {pet_id}"))?;
    let mut ui = crate::window::UiState::load();
    ui.active_pet = Some(pet_id.clone());
    ui.save();
    let info = PetInfo {
        manifest: Some(manifest.clone()),
        origin,
        dir: None,
        error: None,
    };
    let _ = app.emit(
        "pet://set-pet",
        serde_json::json!({
            "manifest": manifest,
            "origin": origin,
            "dir": serde_json::Value::Null,
        }),
    );
    let _ = state;
    Ok(info)
}

#[tauri::command]
pub fn install_petpack(path: String) -> Result<PetInfo, String> {
    let is_zip = std::path::Path::new(&path)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase() == "petpack")
        .unwrap_or(false);
    crate::pets::install_petpack(&crate::guard::PetPackHit { path, is_zip })
}

#[tauri::command]
pub fn get_active_pet(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<PetInfo, String> {
    let cfg = state.config_snapshot();
    let pet_id = crate::window::UiState::load()
        .active_pet
        .unwrap_or_else(|| cfg.general.active_pet.clone());
    let (manifest, origin) = crate::pets::find_manifest(&pet_id)
        .ok_or_else(|| format!("未找到宠物皮肤: {pet_id}"))?;
    let _ = app;
    Ok(PetInfo {
        manifest: Some(manifest),
        origin,
        dir: None,
        error: None,
    })
}

/* ------------------------------------------------------------------ */
/* Feeding / guardrails                                                */
/* ------------------------------------------------------------------ */

#[tauri::command]
pub fn feed_files(paths: Vec<String>) -> FeedContext {
    crate::guard::build_feed_context(&paths)
}

/* ------------------------------------------------------------------ */
/* Agent sessions                                                      */
/* ------------------------------------------------------------------ */

#[tauri::command]
pub fn get_provider_statuses(state: State<'_, Arc<AppState>>) -> Vec<crate::agents::ProviderStatus> {
    all_provider_statuses(&state.config_snapshot())
}

/// Status list for every known provider: resolved path, version probe and
/// the merged (user overrides + cached probes) model options.
fn all_provider_statuses(cfg: &Config) -> Vec<crate::agents::ProviderStatus> {
    let mut out = Vec::new();
    for id in ["cc", "codex", "antigravity", "workbuddy"] {
        match provider_spec(cfg, id) {
            Ok(spec) => {
                let enabled = cfg.provider(id).map(|p| p.enabled).unwrap_or(false);
                out.push(crate::agents::provider_status(&spec, enabled));
            }
            Err(err) => {
                let pc = cfg.provider(id);
                let configured = pc.map(|p| p.models.clone()).unwrap_or_default();
                out.push(crate::agents::ProviderStatus {
                    id: id.to_string(),
                    enabled: pc.map(|p| p.enabled).unwrap_or(false),
                    adapter: pc.map(|p| p.adapter.clone()).unwrap_or_default(),
                    bin: pc.map(|p| p.bin.clone()).unwrap_or_default(),
                    path: None,
                    available: false,
                    readonly_args: pc.map(|p| p.readonly_args.clone()).unwrap_or_default(),
                    version: Some(err),
                    model: pc.map(|p| p.model.clone()).unwrap_or_default(),
                    models: configured.clone(),
                    model_options: crate::agents::models::merged_model_options(id, &configured),
                })
            }
        }
    }
    if cfg.custom_provider().enabled {
        if let Ok(spec) = provider_spec(cfg, "custom") {
            out.push(crate::agents::provider_status(&spec, true));
        }
    }
    out
}

/// Re-probe model lists. `Some(id)` refreshes a single CLI; `None` refreshes
/// every enabled CLI present on this machine (probes run in parallel, each
/// bounded by [`crate::agents::models::PROBE_TIMEOUT`]). Fresh results land
/// in `~/.pet-agent/models-cache.json` and the status list is returned.
#[tauri::command]
pub async fn refresh_provider_models(
    state: State<'_, Arc<AppState>>,
    provider_id: Option<String>,
) -> Result<Vec<crate::agents::ProviderStatus>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = state.config_snapshot();
        let ids: Vec<String> = match provider_id {
            Some(id) => {
                // validate early so a typo surfaces instead of a silent no-op
                provider_spec(&cfg, &id)?;
                vec![id]
            }
            None => ["cc", "codex", "antigravity", "workbuddy"]
                .into_iter()
                .filter(|id| provider_spec(&cfg, id).is_ok())
                .map(|id| id.to_string())
                .collect(),
        };
        let path_string = crate::pathenv::child_path_string(&cfg.path_extra);
        let probed: Vec<(String, Vec<crate::agents::models::ModelOption>)> =
            std::thread::scope(|scope| {
                let handles: Vec<_> = ids
                    .iter()
                    .map(|id| {
                        let spec = provider_spec(&cfg, id);
                        let path_string = path_string.as_str();
                        scope.spawn(move || {
                            let models = spec
                                .map(|s| crate::agents::models::detect_provider_models(&s, path_string))
                                .unwrap_or_default();
                            (id.clone(), models)
                        })
                    })
                    .collect();
                handles.into_iter().filter_map(|h| h.join().ok()).collect()
            });
        for (id, models) in probed {
            if !models.is_empty() {
                crate::agents::models::store_cache(&id, &models);
            }
        }
        Ok(all_provider_statuses(&cfg))
    })
    .await
    .map_err(|e| format!("任务调度失败: {e}"))?
}

#[tauri::command]
pub async fn send_prompt(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    req: PromptRequest,
    on_event: Channel<AgentStreamEvent>,
) -> Result<PromptResult, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        send_prompt_sync(&app, &state, req, on_event)
    })
    .await
    .map_err(|e| format!("任务调度失败: {e}"))?
}

fn send_prompt_sync(
    app: &AppHandle,
    state: &AppState,
    req: PromptRequest,
    on_event: Channel<AgentStreamEvent>,
) -> Result<PromptResult, String> {
    let cfg = state.config_snapshot();
    let spec = provider_spec(&cfg, &req.provider)?;

    // The CLI must start in a real directory — fall back to $HOME when the
    // HUD sent a placeholder (~) or a stale path.
    let cwd = {
        let candidate = req.cwd.trim();
        let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
        if candidate.is_empty() || candidate == "~" || !std::path::Path::new(candidate).is_dir() {
            home
        } else {
            candidate.to_string()
        }
    };
    let req = PromptRequest { cwd, ..req };

    let sid = req.session_id.clone().unwrap_or_else(|| {
        uuid::Uuid::new_v4().to_string()
    });
    let attachments = context_for_cli(&req.attachments, &req.unlocked);

    // Persist the user turn first.
    let is_new = req.session_id.is_none();
    if is_new {
        let title: String = req.prompt.chars().take(40).collect();
        state.db.create_session(&sid, &req.provider, &req.cwd, &title);
    }
    state
        .db
        .add_message(&sid, "user", &req.prompt, &req.attachments, "done");
    let assistant_row = state.db.add_message(&sid, "assistant", "", &[], "streaming");

    let run_req = PromptRequest {
        provider: req.provider.clone(),
        prompt: req.prompt.clone(),
        attachments,
        cwd: req.cwd.clone(),
        external_sid: req.external_sid.clone(),
        session_id: Some(sid.clone()),
        unlocked: vec![],
        model: req.model.clone(),
    };

    let output = crate::agents::run_prompt(app, &state.registry, &spec, run_req, on_event, sid.clone())?;

    state.db.set_external_sid(&sid, output.external_sid.as_deref().unwrap_or(""));
    state.db.update_message_status(assistant_row, output.status, Some(&output.final_text));

    Ok(PromptResult {
        session_id: sid,
        external_sid: output.external_sid,
        status: output.status,
    })
}

#[tauri::command]
pub fn abort_session(state: State<'_, Arc<AppState>>, session_id: String) -> bool {
    state.registry.abort(&session_id)
}

#[tauri::command]
pub fn list_sessions(
    state: State<'_, Arc<AppState>>,
    provider: Option<String>,
    limit: Option<usize>,
) -> Vec<SessionInfo> {
    let rows: Vec<SessionRow> = state.db.list_sessions(provider.as_deref(), limit.unwrap_or(30));
    rows.into_iter()
        .map(|s| {
            let messages: Vec<ChatMessage> = state
                .db
                .list_messages(&s.id)
                .into_iter()
                .map(|m: MessageRow| ChatMessage {
                    id: m.id,
                    session_id: m.session_id,
                    role: m.role,
                    content: m.content,
                    attachments: m.attachments,
                    status: m.status,
                    created_at: m.created_at,
                })
                .collect();
            SessionInfo {
                id: s.id,
                provider: s.provider,
                external_sid: s.external_sid,
                cwd: s.cwd,
                title: s.title,
                created_at: s.created_at,
                updated_at: s.updated_at,
                messages,
            }
        })
        .collect()
}

/* ------------------------------------------------------------------ */
/* Todos & reminders                                                   */
/* ------------------------------------------------------------------ */

#[tauri::command]
pub fn list_todos(state: State<'_, Arc<AppState>>) -> Vec<crate::tasks::db::TodoRow> {
    state.db.list_todos()
}

#[tauri::command]
pub fn add_todo(
    state: State<'_, Arc<AppState>>,
    content: String,
    context_path: Option<String>,
) -> i64 {
    state.db.add_todo(&content, context_path.as_deref(), 0)
}

#[tauri::command]
pub fn toggle_todo(state: State<'_, Arc<AppState>>, id: i64) {
    state.db.toggle_todo(id);
}

#[tauri::command]
pub fn delete_todo(state: State<'_, Arc<AppState>>, id: i64) {
    state.db.delete_todo(id);
}

#[tauri::command]
pub fn clear_done_todos(state: State<'_, Arc<AppState>>) {
    state.db.clear_done_todos();
}

#[tauri::command]
pub fn list_reminders(
    state: State<'_, Arc<AppState>>,
    include_done: Option<bool>,
) -> Vec<crate::tasks::db::ReminderRow> {
    state.db.list_reminders(include_done.unwrap_or(false))
}

#[tauri::command]
pub fn add_reminder(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    expr: String,
    message: String,
) -> Result<crate::tasks::db::ReminderRow, String> {
    let now = chrono::Utc::now().timestamp_millis();
    let (trigger_at, cron) = crate::tasks::reminders::parse_expression(&expr, now)?;
    let id = state.db.add_reminder(&message, trigger_at, cron.as_deref());
    if let Some(tx) = state.reminder_tx.get() {
        let _ = tx.send(Wake::Changed);
    }
    let _ = app.emit("hud://refresh-tasks", serde_json::json!({ "reason": "reminder-added" }));
    Ok(crate::tasks::db::ReminderRow {
        id,
        message,
        trigger_at,
        cron_expr: cron,
        status: "pending".into(),
        created_at: now,
    })
}

#[tauri::command]
pub fn dismiss_reminder(state: State<'_, Arc<AppState>>, id: i64) {
    state.db.set_reminder_status(id, "dismissed");
}

#[tauri::command]
pub fn snooze_reminder(
    state: State<'_, Arc<AppState>>,
    id: i64,
    minutes: Option<i64>,
) {
    state.db.snooze_reminder(id, minutes.unwrap_or(10));
    if let Some(tx) = state.reminder_tx.get() {
        let _ = tx.send(Wake::Changed);
    }
}

/* ------------------------------------------------------------------ */
/* Window & pet control                                                */
/* ------------------------------------------------------------------ */

#[tauri::command]
pub fn set_pet_bitmask(state: State<'_, SensorState>, words: Vec<u32>) {
    *state.mask.lock().unwrap() = crate::bitmask::Bitmask::from_words(&words);
}

#[tauri::command]
pub fn set_sleep(app: AppHandle, state: State<'_, Arc<AppState>>, sleep: bool) {
    if let Some(sensor) = app.try_state::<SensorState>() {
        sensor.sleep.store(sleep, std::sync::atomic::Ordering::Relaxed);
    }
    let _ = app.emit(
        "pet://state",
        serde_json::json!({ "state": if sleep { "sleep" } else { "idle" } }),
    );
    let lock_result = state.tray_sleep.lock();
    if let Ok(guard) = lock_result {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_checked(sleep);
        }
    }
}

#[tauri::command]
pub fn is_sleeping(app: AppHandle) -> bool {
    app.try_state::<SensorState>()
        .map(|s| s.sleep.load(std::sync::atomic::Ordering::Relaxed))
        .unwrap_or(false)
}

pub fn toggle_hud(app: &AppHandle) {
    let Some(hud) = app.get_webview_window(crate::window::HUD) else { return };
    match hud.is_visible() {
        Ok(true) => {
            let _ = hud.hide();
        }
        _ => show_hud_impl(app),
    }
}

pub fn show_hud_impl(app: &AppHandle) {
    let Some(hud) = app.get_webview_window(crate::window::HUD) else { return };
    if crate::window::position_hud_near_pet(app).is_ok() {
        crate::window::show_without_activation(&hud);
        let _ = hud.set_focus();
    }
}

#[tauri::command]
pub fn show_hud(app: AppHandle) {
    show_hud_impl(&app);
}

#[tauri::command]
pub fn hide_hud(app: AppHandle) {
    if let Some(hud) = app.get_webview_window(crate::window::HUD) {
        let _ = hud.hide();
    }
}

#[tauri::command]
pub fn toggle_hud_cmd(app: AppHandle) {
    toggle_hud(&app);
}

#[tauri::command]
pub fn start_pet_drag(app: AppHandle) {
    if let Some(pet) = app.get_webview_window(crate::window::PET) {
        let _ = pet.start_dragging();
    }
}

#[tauri::command]
pub fn start_hud_drag(app: AppHandle) {
    if let Some(hud) = app.get_webview_window(crate::window::HUD) {
        let _ = hud.start_dragging();
    }
}

#[tauri::command]
pub fn set_pet_size(app: AppHandle, width: f64, height: f64) {
    if let Some(pet) = app.get_webview_window(crate::window::PET) {
        // derive the tier from the base rig size and persist it in ui-state.json
        let scale = crate::window::clamp_pet_scale(
            width / crate::window::PET_BASE_W,
        );
        let _ = height; // tier math anchors on width; height follows the 26:24 ratio
        let mut ui = crate::window::UiState::load();
        ui.pet_scale = Some(scale);
        ui.save();
        crate::window::resize_pet_centered(&pet, scale);
    }
}

#[tauri::command]
pub fn get_pet_scale() -> f64 {
    crate::window::UiState::load()
        .pet_scale
        .map(crate::window::clamp_pet_scale)
        .unwrap_or(1.0)
}

/// Native right-click menu on the pet itself (never clipped by the small
/// transparent stage window). Item ids intentionally reuse the tray handlers —
/// the tray's `on_menu_event` closure is registered as a *global* menu
/// listener, so popup-menu events route through the same match arms.
#[tauri::command]
pub fn show_pet_context_menu(app: AppHandle) -> Result<(), String> {
    use tauri::menu::{CheckMenuItem, MenuBuilder, MenuItem, SubmenuBuilder};

    let pet = app
        .get_webview_window(crate::window::PET)
        .ok_or_else(|| "pet window missing".to_string())?;

    let ui = crate::window::UiState::load();
    let active = ui
        .active_pet
        .unwrap_or_else(|| {
            app.state::<Arc<AppState>>()
                .config_snapshot()
                .general
                .active_pet
                .clone()
        });

    let mut pet_items: Vec<tauri::menu::MenuItem<tauri::Wry>> = Vec::new();
    for info in crate::pets::builtin_info().iter().chain(crate::pets::scan_user_pets().iter()) {
        if let Some(m) = &info.manifest {
            let mark = if m.id == active { "● " } else { "○ " };
            let item = MenuItem::with_id(
                &app,
                &format!("switch:{}", m.id),
                &format!("{mark}{}", m.name),
                true,
                None::<&str>,
            )
            .map_err(|e| e.to_string())?;
            pet_items.push(item);
        }
    }
    let mut pet_submenu = SubmenuBuilder::new(&app, "切换宠物");
    for item in &pet_items {
        pet_submenu = pet_submenu.item(item);
    }
    let pet_menu = pet_submenu.build().map_err(|e| e.to_string())?;

    let hud_item = MenuItem::with_id(&app, "hud", "唤出对话", true, None::<&str>).map_err(|e| e.to_string())?;
    let settings_item = MenuItem::with_id(&app, "settings", "设置…", true, None::<&str>).map_err(|e| e.to_string())?;
    let sleeping = app
        .try_state::<SensorState>()
        .map(|s| s.sleep.load(std::sync::atomic::Ordering::Relaxed))
        .unwrap_or(false);
    let sleep_item =
        CheckMenuItem::with_id(&app, "sleep", "免打扰模式", true, sleeping, None::<&str>)
            .map_err(|e| e.to_string())?;
    let hide_item = MenuItem::with_id(&app, "hide_pet", "隐藏桌宠", true, None::<&str>).map_err(|e| e.to_string())?;

    let menu = MenuBuilder::new(&app)
        .item(&hud_item)
        .item(&pet_menu)
        .separator()
        .item(&settings_item)
        .item(&sleep_item)
        .separator()
        .item(&hide_item)
        .build()
        .map_err(|e| e.to_string())?;

    pet.popup_menu(&menu).map_err(|e| e.to_string())
}

/* ------------------------------------------------------------------ */
/* Doctor / updater / mcp                                              */
/* ------------------------------------------------------------------ */

#[tauri::command]
pub fn run_doctor(app: AppHandle, state: State<'_, Arc<AppState>>) -> crate::doctor::DoctorReport {
    crate::doctor::build(&app, &state.db)
}

#[tauri::command]
pub fn check_update(app: AppHandle) -> crate::updater::UpdateStatus {
    crate::updater::check(&app)
}

#[tauri::command]
pub fn install_update(app: AppHandle) -> crate::updater::UpdateStatus {
    crate::updater::install(&app)
}

#[tauri::command]
pub fn get_mcp_status(app: AppHandle) -> McpStatus {
    let cfg = crate::config::load_or_init();
    let running = app
        .try_state::<crate::mcp::McpServer>()
        .map(|s| *s.running.lock().unwrap())
        .unwrap_or(false);
    McpStatus {
        enabled: cfg.mcp.enabled,
        running,
        url: running.then(|| format!("http://127.0.0.1:{}/mcp", cfg.mcp.port)),
        token_path: crate::config::dirs().token.to_string_lossy().to_string(),
        tools: crate::mcp::TOOLS.iter().map(|s| s.to_string()).collect(),
    }
}

#[tauri::command]
pub fn copy_text(app: AppHandle, text: String) -> Result<(), String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}
