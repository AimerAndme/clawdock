//! GitHub-Releases auto-update (TECHNICAL_DESIGN.md §5.1): `latest.json`
//! polling with multi-source fallback + optional `github_proxy` prefix, and
//! a strictly restrained UI (badge + `/update`, never a blocking modal).

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct UpdateStatus {
    pub state: UpdateState,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
    pub progress: Option<f64>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateState {
    NotConfigured,
    Checking,
    UpToDate,
    Available,
    Downloading,
    Ready,
    Error,
}

impl UpdateStatus {
    fn emit(&self, app: &AppHandle) {
        let _ = app.emit("update://status", self);
    }

    fn quick(state: UpdateState, app: &AppHandle, message: Option<String>) -> Self {
        let s = Self {
            state,
            current_version: current_version(app),
            latest_version: None,
            notes: None,
            progress: None,
            message,
        };
        s.emit(app);
        s
    }
}

pub fn current_version(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Endpoints: tauri.conf.json defaults are replaced by an explicit list so we
/// can apply the `github_proxy` prefix and user-config fallback mirrors.
fn build_endpoints(
    app: &AppHandle,
) -> Result<Vec<url::Url>, String> {
    let cfg = crate::config::load_or_init();
    let mut raw: Vec<String> = Vec::new();
    let plugin_cfg = app
        .config()
        .plugins
        .0
        .get("updater")
        .cloned();
    if let Some(v) = plugin_cfg {
        if let Some(endpoints) = v.get("endpoints").and_then(|e| e.as_array()) {
            for e in endpoints.iter().filter_map(|e| e.as_str()) {
                raw.push(e.to_string());
            }
        }
    }
    for extra in &cfg.updater.endpoints {
        raw.push(extra.clone());
    }
    // dedupe, preserve order
    let mut seen = std::collections::HashSet::new();
    raw.retain(|u| seen.insert(u.clone()));

    let proxy = cfg.updater.github_proxy.trim().to_string();
    let mut urls = Vec::new();
    for u in raw {
        let candidate = if !proxy.is_empty() && u.starts_with("https://") && !u.starts_with(&proxy) {
            format!("{}{}", proxy, u)
        } else {
            u.clone()
        };
        if let Ok(parsed) = candidate.parse() {
            urls.push(parsed);
        }
        // also try the un-proxied original as a later fallback
        if candidate != u {
            if let Ok(parsed) = u.parse() {
                urls.push(parsed);
            }
        }
    }
    if urls.is_empty() {
        return Err("未配置更新源".into());
    }
    Ok(urls)
}

pub fn check(app: &AppHandle) -> UpdateStatus {
    // Empty pubkey ⇒ the developer has not generated signing keys yet.
    let pubkey = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|p| p.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if pubkey.is_empty() {
        return UpdateStatus::quick(
            UpdateState::NotConfigured,
            app,
            Some("未配置更新签名公钥（发布前运行 tauri signer generate）".into()),
        );
    }

    UpdateStatus::quick(UpdateState::Checking, app, None);
    let urls = match build_endpoints(app) {
        Ok(u) => u,
        Err(e) => return UpdateStatus::quick(UpdateState::Error, app, Some(e)),
    };

    let result = tauri::async_runtime::block_on(async {
        let builder = app.updater_builder();
        let builder = match builder.endpoints(urls) {
            Ok(b) => b,
            Err(e) => return Err(e.to_string()),
        };
        let updater = builder.build().map_err(|e| e.to_string())?;
        updater.check().await.map_err(|e| e.to_string())
    });

    match result {
        Ok(Some(update)) => {
            let status = UpdateStatus {
                state: UpdateState::Available,
                current_version: current_version(app),
                latest_version: Some(update.version.clone()),
                notes: update.body.clone(),
                progress: None,
                message: None,
            };
            status.emit(app);
            // Keep the Update object around for install via a second command.
            *updater_lock().lock().unwrap() = Some(update);
            status
        }
        Ok(None) => UpdateStatus::quick(UpdateState::UpToDate, app, None),
        Err(e) => UpdateStatus::quick(UpdateState::Error, app, Some(e)),
    }
}

pub fn install(app: &AppHandle) -> UpdateStatus {
    let update = match updater_lock().lock().unwrap().take() {
        Some(u) => u,
        None => {
            return UpdateStatus::quick(
                UpdateState::Error,
                app,
                Some("请先执行 /update 检查新版本".into()),
            )
        }
    };
    let latest = update.version.clone();
    UpdateStatus::quick(UpdateState::Downloading, app, None);
    let app_for_cb = app.clone();
    let result = tauri::async_runtime::block_on(async {
        let mut downloaded: u64 = 0;
        update
            .download_and_install(
                move |chunk, total| {
                    downloaded += chunk as u64;
                    let progress = total.map(|t| downloaded as f64 / t as f64);
                    let status = UpdateStatus {
                        state: UpdateState::Downloading,
                        current_version: current_version(&app_for_cb),
                        latest_version: Some(latest.clone()),
                        notes: None,
                        progress,
                        message: None,
                    };
                    status.emit(&app_for_cb);
                },
                || {},
            )
            .await
            .map_err(|e| e.to_string())
    });

    match result {
        Ok(()) => {
            let status = UpdateStatus::quick(UpdateState::Ready, app, None);
            // Restart into the new version (config/db/pets live in ~/.pet-agent,
            // untouched by the upgrade).
            let app_restart = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(800));
                app_restart.restart();
            });
            status
        }
        Err(e) => UpdateStatus::quick(UpdateState::Error, app, Some(e)),
    }
}

fn updater_lock() -> &'static std::sync::Mutex<Option<tauri_plugin_updater::Update>> {
    static CELL: std::sync::OnceLock<std::sync::Mutex<Option<tauri_plugin_updater::Update>>> =
        std::sync::OnceLock::new();
    CELL.get_or_init(|| std::sync::Mutex::new(None))
}
