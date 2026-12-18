//! Dynamic per-CLI model discovery + local disk cache + user overrides.
//!
//! Sources (T3-style, one strategy per CLI family):
//! - `antigravity` (`agy`): `<bin> models` TSV listing (`id\tlabel`);
//! - `cc` (Claude Code): `~/.claude/settings.json` env relay mapping
//!   (`ANTHROPIC_DEFAULT_*_MODEL` etc.), official aliases as fallback;
//! - `codex`: `~/.codex/models_cache.json` (visibility-filtered) plus the
//!   top-level `model` from `~/.codex/config.toml`;
//! - other ACP agents (`workbuddy`): one read-only ACP handshake
//!   (`initialize` → `session/new`), models read from the reply;
//! - results persist per provider in `~/.pet-agent/models-cache.json`.
//!
//! Every probe is bounded by [`PROBE_TIMEOUT`], runs off the main thread and
//! degrades to an empty list — discovery must never block a prompt run.
//! Hand-written `models` arrays in config.toml always merge ahead of the
//! dynamically detected entries (dedup by id).

use super::proc;
use super::types::Adapter;
use super::ProviderSpec;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// Hard bound for any single probe (spawn + IO + teardown).
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct ModelOption {
    pub id: String,
    pub label: String,
}

impl ModelOption {
    pub fn new(id: &str, label: &str) -> Self {
        Self { id: id.to_string(), label: label.to_string() }
    }

    /// An option whose label is just its id (relay ids, hand-written entries).
    pub fn simple(id: &str) -> Self {
        Self::new(id, id)
    }
}

/* ------------------------------------------------------------------ */
/* Disk cache (~/.pet-agent/models-cache.json)                         */
/* ------------------------------------------------------------------ */

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CachedProviderModels {
    pub updated_at: i64,
    pub models: Vec<ModelOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
struct CacheFile {
    providers: std::collections::HashMap<String, CachedProviderModels>,
}

fn cache_path() -> PathBuf {
    crate::config::dirs().root.join("models-cache.json")
}

/// Serialises concurrent read-modify-write cycles on the cache file.
static CACHE_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

/// Cached dynamic models for one provider, if a usable entry exists.
pub fn cached_models(provider_id: &str) -> Option<Vec<ModelOption>> {
    cached_models_at(&cache_path(), provider_id)
}

/// Persist one provider's freshly probed list (best-effort, never panics).
pub fn store_cache(provider_id: &str, models: &[ModelOption]) {
    store_cache_at(&cache_path(), provider_id, models, chrono::Utc::now().timestamp());
}

fn cached_models_at(path: &Path, provider_id: &str) -> Option<Vec<ModelOption>> {
    let _guard = CACHE_LOCK.lock().ok()?;
    let raw = std::fs::read_to_string(path).ok()?;
    let cache: CacheFile = serde_json::from_str(&raw).ok()?;
    cache.providers.get(provider_id).map(|c| c.models.clone())
}

fn store_cache_at(path: &Path, provider_id: &str, models: &[ModelOption], updated_at: i64) {
    let Ok(_guard) = CACHE_LOCK.lock() else { return };
    let mut cache: CacheFile = std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    cache.providers.insert(
        provider_id.to_string(),
        CachedProviderModels { updated_at, models: models.to_vec() },
    );
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(&cache) {
        let _ = std::fs::write(path, text);
    }
}

/* ------------------------------------------------------------------ */
/* Merge rule                                                          */
/* ------------------------------------------------------------------ */

/// User hand-written `models` (config.toml) always come first; dynamically
/// detected options append after them. Dedup by `id`, first occurrence wins.
pub fn merge_model_options(user: &[String], dynamic: &[ModelOption]) -> Vec<ModelOption> {
    let mut out: Vec<ModelOption> = user
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(ModelOption::simple)
        .collect();
    for m in dynamic {
        if !out.iter().any(|o| o.id == m.id) {
            out.push(m.clone());
        }
    }
    out
}

/// The list the UI shows for a provider: user overrides + cached probes.
pub fn merged_model_options(provider_id: &str, user_models: &[String]) -> Vec<ModelOption> {
    let dynamic = cached_models(provider_id).unwrap_or_default();
    merge_model_options(user_models, &dynamic)
}

/* ------------------------------------------------------------------ */
/* Pure parsers                                                        */
/* ------------------------------------------------------------------ */

/// `agy models` TSV output: `id\tlabel` per line. Hint lines without a tab
/// (e.g. `Fetching available models...`) and blank lines are skipped.
pub fn parse_agy_models_tsv(output: &str) -> Vec<ModelOption> {
    let mut out: Vec<ModelOption> = Vec::new();
    for line in output.lines() {
        // leading whitespace only — a trailing tab marks an empty label and
        // must survive until the split below
        let line = line.trim_end_matches('\r').trim_start();
        if line.is_empty() {
            continue;
        }
        let Some((id, label)) = line.split_once('\t') else { continue };
        let id = id.trim();
        if id.is_empty() {
            continue;
        }
        let label = label.trim();
        let opt = if label.is_empty() { ModelOption::simple(id) } else { ModelOption::new(id, label) };
        if !out.contains(&opt) {
            out.push(opt);
        }
    }
    out
}

/// Claude official alias fallback for machines without a relay config.
fn claude_alias_fallback() -> Vec<ModelOption> {
    vec![
        ModelOption::new("sonnet", "Sonnet"),
        ModelOption::new("opus", "Opus"),
        ModelOption::new("haiku", "Haiku"),
    ]
}

/// Strip a trailing context-window suffix such as `[1M]` from a model id.
fn strip_context_suffix(id: &str) -> &str {
    let t = id.trim();
    if let Some(open) = t.find('[') {
        if t.ends_with(']') {
            return t[..open].trim();
        }
    }
    t
}

/// `~/.claude/settings.json`: every `env` key containing `MODEL` with a
/// non-empty value (relay overrides like `ANTHROPIC_DEFAULT_OPUS_MODEL`,
/// their `*_NAME` twins, `ANTHROPIC_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`),
/// plus the top-level `model` alias. Ordered opus → sonnet → haiku → fable →
/// other. Falls back to the official aliases when nothing custom is set.
pub fn claude_model_options_from_json(text: &str) -> Vec<ModelOption> {
    let Ok(v) = serde_json::from_str::<Value>(text) else {
        return claude_alias_fallback();
    };
    let mut tiered: Vec<(u8, String)> = Vec::new();
    if let Some(env) = v.get("env").and_then(|e| e.as_object()) {
        for (key, val) in env {
            let upper = key.to_uppercase();
            if !upper.contains("MODEL") {
                continue;
            }
            let Some(raw) = val.as_str() else { continue };
            let id = strip_context_suffix(raw);
            if id.is_empty() {
                continue;
            }
            let tier = if upper.contains("OPUS") {
                0
            } else if upper.contains("SONNET") {
                1
            } else if upper.contains("HAIKU") {
                2
            } else if upper.contains("FABLE") {
                3
            } else {
                4
            };
            tiered.push((tier, id.to_string()));
        }
    }
    tiered.sort_by_key(|(tier, _)| *tier);
    let mut ids: Vec<String> = Vec::new();
    for (_, id) in tiered {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    if let Some(top) = v.get("model").and_then(|m| m.as_str()).map(str::trim) {
        if !top.is_empty() && !ids.iter().any(|i| i == top) {
            ids.push(top.to_string());
        }
    }
    if ids.is_empty() {
        return claude_alias_fallback();
    }
    ids.iter().map(|i| ModelOption::simple(i)).collect()
}

/// `~/.codex/models_cache.json`: keep conversational models only — anything
/// marked `hide`/`hidden`/`internal` (e.g. `codex-auto-review`) is dropped.
pub fn codex_models_from_cache(text: &str) -> Vec<ModelOption> {
    let Ok(v) = serde_json::from_str::<Value>(text) else { return vec![] };
    let Some(models) = v.get("models").and_then(|m| m.as_array()) else { return vec![] };
    let mut out: Vec<ModelOption> = Vec::new();
    for m in models {
        let Some(slug) = m.get("slug").or_else(|| m.get("id")).and_then(|s| s.as_str()) else {
            continue;
        };
        let slug = slug.trim();
        if slug.is_empty() {
            continue;
        }
        let visibility = m.get("visibility").and_then(|s| s.as_str()).unwrap_or("");
        if matches!(visibility, "hide" | "hidden" | "internal") {
            continue;
        }
        if slug.starts_with("codex-auto") {
            continue;
        }
        let label = m
            .get("display_name")
            .or_else(|| m.get("title"))
            .and_then(|s| s.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(slug);
        let opt = ModelOption::new(slug, label);
        if !out.contains(&opt) {
            out.push(opt);
        }
    }
    out
}

/// Top-level `model` from `~/.codex/config.toml` (the CLI's current pick).
pub fn codex_config_model(text: &str) -> Option<String> {
    let v: toml::Value = toml::from_str(text).ok()?;
    let m = v.get("model")?.as_str()?.trim().to_string();
    if m.is_empty() { None } else { Some(m) }
}

/// `session/new` result of an ACP handshake: `models.availableModels` (T3
/// flavour), `models.available` (ACP spec) or `configOptions` entries with
/// `category == "model"`. Dedup by id.
pub fn acp_models_from_result(result: &Value) -> Vec<ModelOption> {
    let mut out: Vec<ModelOption> = Vec::new();
    if let Some(models) = result.get("models") {
        for key in ["availableModels", "available"] {
            if let Some(arr) = models.get(key) {
                out.extend(options_from_array(arr));
            }
        }
    }
    if let Some(configs) = result.get("configOptions").and_then(|c| c.as_array()) {
        for cfg in configs {
            if cfg.get("category").and_then(|c| c.as_str()) == Some("model") {
                if let Some(arr) = cfg.get("options") {
                    out.extend(options_from_array(arr));
                }
            }
        }
    }
    let mut seen: HashSet<String> = HashSet::new();
    out.into_iter().filter(|m| seen.insert(m.id.clone())).collect()
}

fn options_from_array(arr: &Value) -> Vec<ModelOption> {
    let Some(items) = arr.as_array() else { return vec![] };
    items
        .iter()
        .filter_map(|it| {
            let id = it
                .get("modelId")
                .or_else(|| it.get("id"))
                .or_else(|| it.get("value"))?
                .as_str()?
                .trim()
                .to_string();
            if id.is_empty() {
                return None;
            }
            let label = match it.get("name").or_else(|| it.get("label")).and_then(|s| s.as_str()) {
                Some(s) if !s.trim().is_empty() => s.trim().to_string(),
                _ => id.clone(),
            };
            Some(ModelOption { id, label })
        })
        .collect()
}

/* ------------------------------------------------------------------ */
/* Probes (process / filesystem, all bounded)                          */
/* ------------------------------------------------------------------ */

fn home() -> PathBuf {
    std::env::var("HOME").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("/"))
}

/// Detect the dynamic model list for one provider. Best-effort: any failure
/// yields an empty list; custom templates are user-list only.
pub fn detect_provider_models(spec: &ProviderSpec, path_string: &str) -> Vec<ModelOption> {
    match spec.adapter {
        Adapter::ClaudeStreamJson => probe_claude_models(),
        Adapter::CodexJsonl => probe_codex_models(),
        Adapter::AcpStdio if spec.id == "antigravity" => {
            let bin = spec.bin_path.clone().unwrap_or_else(|| PathBuf::from(&spec.bin));
            probe_cli_models_listing(&bin, path_string)
        }
        Adapter::AcpStdio => probe_acp_models(spec, path_string),
        Adapter::CliStream | Adapter::Custom => Vec::new(),
    }
}

/// cc: read the relay mapping from `~/.claude/settings.json`.
pub fn probe_claude_models() -> Vec<ModelOption> {
    let path = home().join(".claude").join("settings.json");
    match std::fs::read_to_string(path) {
        Ok(text) => claude_model_options_from_json(&text),
        Err(_) => claude_alias_fallback(),
    }
}

/// codex: current `model` from config.toml first, then the visible entries
/// of models_cache.json.
pub fn probe_codex_models() -> Vec<ModelOption> {
    let codex_dir = home().join(".codex");
    let mut dynamic: Vec<ModelOption> = Vec::new();
    if let Ok(text) = std::fs::read_to_string(codex_dir.join("config.toml")) {
        if let Some(m) = codex_config_model(&text) {
            dynamic.push(ModelOption::simple(&m));
        }
    }
    if let Ok(text) = std::fs::read_to_string(codex_dir.join("models_cache.json")) {
        dynamic.extend(codex_models_from_cache(&text));
    }
    let mut seen: HashSet<String> = HashSet::new();
    dynamic.into_iter().filter(|m| seen.insert(m.id.clone())).collect()
}

/// antigravity: `<bin> models` — TSV `id\tlabel`, zero-zombie teardown.
pub fn probe_cli_models_listing(bin: &Path, path_string: &str) -> Vec<ModelOption> {
    let mut cmd = std::process::Command::new(bin);
    cmd.arg("models").current_dir(home());
    proc::apply_headless_env(&mut cmd, path_string);
    let Ok(mut child) = proc::spawn_tracked_with_stdin(&mut cmd, false) else {
        return vec![];
    };
    let stdout = child.child.stdout.take();
    let reader = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(mut out) = stdout {
            let _ = out.read_to_string(&mut buf);
        }
        buf
    });
    let deadline = Instant::now() + PROBE_TIMEOUT;
    while !reader.is_finished() {
        if Instant::now() >= deadline {
            child.kill_tree();
            let _ = reader.join();
            return vec![];
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    child.kill_tree(); // reap the exited tree
    match reader.join() {
        Ok(text) => parse_agy_models_tsv(&text),
        Err(_) => vec![],
    }
}

/// workbuddy & other ACP agents: one read-only `initialize` → `session/new`
/// handshake; models are read from the `session/new` reply, then the whole
/// tree is torn down immediately.
pub fn probe_acp_models(spec: &ProviderSpec, path_string: &str) -> Vec<ModelOption> {
    let bin = spec.bin_path.clone().unwrap_or_else(|| PathBuf::from(&spec.bin));
    let mut cmd = std::process::Command::new(&bin);
    if spec.readonly_args.is_empty() {
        cmd.arg("acp");
    } else {
        cmd.args(&spec.readonly_args);
    }
    cmd.args(&spec.extra_args).current_dir(home());
    proc::apply_headless_env(&mut cmd, path_string);
    let Ok(mut child) = proc::spawn_tracked_with_stdin(&mut cmd, true) else {
        return vec![];
    };
    let mut stdin = match child.child.stdin.take() {
        Some(s) => s,
        None => {
            child.kill_tree();
            return vec![];
        }
    };
    let stderr = child.child.stderr.take();
    let _drain = std::thread::spawn(move || {
        if let Some(mut err) = stderr {
            let mut sink = Vec::new();
            let _ = err.read_to_end(&mut sink);
        }
    });
    let stdout = child.child.stdout.take();
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let reader = std::thread::spawn(move || {
        if let Some(out) = stdout {
            for line in BufReader::new(out).lines() {
                match line {
                    Ok(l) => {
                        if tx.send(l).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        }
    });

    let home_str = home().to_string_lossy().to_string();
    let requests = [
        json!({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false } }
            }
        }),
        json!({
            "jsonrpc": "2.0", "id": 2, "method": "session/new",
            "params": { "cwd": home_str }
        }),
    ];
    for req in &requests {
        let Ok(line) = serde_json::to_string(req) else { break };
        if stdin
            .write_all(line.as_bytes())
            .and_then(|_| stdin.write_all(b"\n"))
            .and_then(|_| stdin.flush())
            .is_err()
        {
            break;
        }
    }

    let deadline = Instant::now() + PROBE_TIMEOUT;
    let mut found = Vec::new();
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match rx.recv_timeout(remaining) {
            Ok(line) => {
                if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                    if v.get("id").and_then(|i| i.as_u64()) == Some(2) {
                        if let Some(result) = v.get("result") {
                            found = acp_models_from_result(result);
                            break;
                        }
                    }
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    child.kill_tree();
    let _ = reader.join();
    found
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agy_tsv_parses_ids_and_skips_hint_lines() {
        let out = "Fetching available models...\r\n\
                   gemini-4-neon-high\tGemini 4 Neon (High)\n\
                   \t\n\
                   claude-opus-5-5-low\tClaude Opus 5.5 (Low)\r\n\
                   gemini-pro-orchestrator\t\n\
                   gemini-4-neon-high\tGemini 4 Neon (High)\n";
        let models = parse_agy_models_tsv(out);
        assert_eq!(
            models,
            vec![
                ModelOption::new("gemini-4-neon-high", "Gemini 4 Neon (High)"),
                ModelOption::new("claude-opus-5-5-low", "Claude Opus 5.5 (Low)"),
                ModelOption::simple("gemini-pro-orchestrator"),
            ]
        );
    }

    #[test]
    fn claude_settings_relay_models_win_with_suffix_stripped() {
        let raw = r#"{
            "env": {
                "ANTHROPIC_AUTH_TOKEN": "secret-token",
                "ANTHROPIC_BASE_URL": "https://relay.example.com",
                "ANTHROPIC_DEFAULT_OPUS_MODEL": "glm-5.4[1M]",
                "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME": "glm-5.4",
                "ANTHROPIC_DEFAULT_SONNET_MODEL": "glm-5.3[1M]",
                "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME": "glm-5.3",
                "ANTHROPIC_DEFAULT_HAIKU_MODEL": "deepseek-v4.1-flash[1M]",
                "ANTHROPIC_DEFAULT_FABLE_MODEL": "glm-5.3-flash[1M]",
                "CLAUDE_CODE_SUBAGENT_MODEL": "deepseek-v4.1-flash",
                "CLAUDE_CODE_EFFORT_LEVEL": "max"
            },
            "model": "haiku"
        }"#;
        let models = claude_model_options_from_json(raw);
        assert_eq!(
            models,
            vec![
                ModelOption::simple("glm-5.4"),
                ModelOption::simple("glm-5.3"),
                ModelOption::simple("deepseek-v4.1-flash"),
                ModelOption::simple("glm-5.3-flash"),
                ModelOption::simple("haiku"),
            ]
        );
    }

    #[test]
    fn claude_without_relay_falls_back_to_official_aliases() {
        let no_env = r#"{ "includeCoAuthoredBy": false }"#;
        assert_eq!(
            claude_model_options_from_json(no_env),
            vec![
                ModelOption::new("sonnet", "Sonnet"),
                ModelOption::new("opus", "Opus"),
                ModelOption::new("haiku", "Haiku"),
            ]
        );
        let env_without_models = r#"{ "env": { "ANTHROPIC_BASE_URL": "https://x" }, "model": "" }"#;
        assert_eq!(claude_model_options_from_json(env_without_models).len(), 3);
        // invalid JSON degrades to the aliases too
        assert_eq!(claude_model_options_from_json("not json").len(), 3);
    }

    #[test]
    fn codex_cache_filters_hidden_and_non_chat_models() {
        let raw = r#"{
            "fetched_at": "2026-12-18T03:24:14Z",
            "models": [
                { "slug": "gpt-reserve", "display_name": "GPT-Reserve", "visibility": "hide" },
                { "slug": "gpt-6-luna", "display_name": "GPT-6-Luna", "visibility": "list" },
                { "slug": "gpt-5.6-luna", "display_name": "GPT-5.6-Luna" },
                { "slug": "codex-auto-review", "display_name": "Codex Auto Review", "visibility": "hide" },
                { "slug": "gpt-5.6-terra", "title": "GPT-5.6-Terra", "visibility": "internal" },
                { "slug": "bare-slug" }
            ]
        }"#;
        let models = codex_models_from_cache(raw);
        assert_eq!(
            models,
            vec![
                ModelOption::new("gpt-6-luna", "GPT-6-Luna"),
                ModelOption::new("gpt-5.6-luna", "GPT-5.6-Luna"),
                ModelOption::simple("bare-slug"),
            ]
        );
    }

    #[test]
    fn codex_config_model_reads_top_level_key() {
        let raw = "notify = [\"x\"]\nmodel_reasoning_effort = \"low\"\nmodel = \"gpt-6.2-astra\"\n\n[mcp_servers.fetch]\ncommand = \"uvx\"\n";
        assert_eq!(codex_config_model(raw), Some("gpt-6.2-astra".into()));
        assert_eq!(codex_config_model("model = \"  \""), None);
        assert_eq!(codex_config_model("[mcp_servers.x]\ncommand = \"y\"\n"), None);
    }

    #[test]
    fn acp_models_parse_available_models_and_config_options() {
        let result: Value = serde_json::from_str(
            r#"{
                "sessionId": "s-1",
                "models": {
                    "availableModels": [
                        { "modelId": "glm-5.4", "name": "GLM 5.4" },
                        { "modelId": "glm-5.4", "name": "GLM 5.4 (duplicate)" },
                        { "modelId": "minimax-m4" }
                    ]
                },
                "configOptions": [
                    { "category": "model", "options": [ { "id": "glm-5.3", "name": "GLM 5.3" } ] },
                    { "category": "other", "options": [ { "id": "zzz" } ] }
                ]
            }"#,
        )
        .unwrap();
        assert_eq!(
            acp_models_from_result(&result),
            vec![
                ModelOption::new("glm-5.4", "GLM 5.4"),
                ModelOption::simple("minimax-m4"),
                ModelOption::new("glm-5.3", "GLM 5.3"),
            ]
        );
    }

    #[test]
    fn merge_puts_user_models_first_and_dedups_by_id() {
        let user = vec![" my-model ".to_string(), String::new(), "glm-5.4".to_string()];
        let dynamic = vec![
            ModelOption::new("glm-5.4", "GLM 5.4"),
            ModelOption::simple("glm-5.3"),
        ];
        assert_eq!(
            merge_model_options(&user, &dynamic),
            vec![
                ModelOption::simple("my-model"),
                ModelOption::simple("glm-5.4"),
                ModelOption::simple("glm-5.3"),
            ]
        );
    }

    #[test]
    fn cache_roundtrip_and_provider_isolation() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("models-cache.json");
        assert!(cached_models_at(&path, "cc").is_none());

        let models = vec![ModelOption::new("glm-5.4", "GLM 5.4")];
        store_cache_at(&path, "cc", &models, 1_700_000_000);
        assert_eq!(cached_models_at(&path, "cc"), Some(models));
        assert!(cached_models_at(&path, "codex").is_none());

        store_cache_at(&path, "codex", &[ModelOption::simple("gpt-6-luna")], 1_700_000_001);
        assert_eq!(cached_models_at(&path, "cc").unwrap().len(), 1);
        assert_eq!(cached_models_at(&path, "codex").unwrap()[0].id, "gpt-6-luna");

        // a corrupt file reads as "no cache" and a subsequent store rewrites it
        std::fs::write(&path, "{ not json").unwrap();
        assert!(cached_models_at(&path, "cc").is_none());
        store_cache_at(&path, "workbuddy", &[ModelOption::simple("glm-5.3")], 5);
        assert_eq!(cached_models_at(&path, "workbuddy").unwrap()[0].id, "glm-5.3");
    }

    #[test]
    #[ignore = "spawns real CLIs and reads the real home dirs — run explicitly"]
    fn live_probe_reports_local_models() {
        let cfg = crate::config::Config::default();
        let path_string = crate::pathenv::child_path_string(&cfg.path_extra);
        for id in ["cc", "codex", "antigravity", "workbuddy"] {
            match crate::commands::provider_spec(&cfg, id) {
                Ok(spec) => {
                    let models = detect_provider_models(&spec, &path_string);
                    let rendered = models
                        .iter()
                        .map(|m| {
                            if m.label == m.id { m.id.clone() } else { format!("{} ({})", m.id, m.label) }
                        })
                        .collect::<Vec<_>>()
                        .join(", ");
                    println!("{id}: [{rendered}]");
                }
                Err(err) => println!("{id}: unavailable ({err})"),
            }
        }
    }
}
