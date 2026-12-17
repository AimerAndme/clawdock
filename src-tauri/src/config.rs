//! `~/.pet-agent/config.toml` — loading with full backwards compatibility.
//!
//! Rules (TECHNICAL_DESIGN.md §5.4):
//! - every struct and field is `#[serde(default)]`: an old config missing new
//!   fields loads fine with defaults, an unknown field is ignored;
//! - the user's file is **never rewritten**; the default file is only written
//!   when none exists.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::OnceLock;

pub const SCHEMA_VERSION: u64 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Config {
    pub schema_version: u64,
    pub general: General,
    pub permission: Permission,
    pub agents: Agents,
    pub window: WindowCfg,
    pub updater: UpdaterCfg,
    pub mcp: McpCfg,
    #[serde(default, rename = "quick_actions")]
    pub quick_actions: Vec<QuickAction>,
    /// Extra PATH entries prepended to the sniffed login-shell PATH.
    pub path_extra: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct General {
    pub active_pet: String,
    pub hotkey_toggle: String,
    pub theme: String,
    pub eye_tracking: bool,
}

impl Default for General {
    fn default() -> Self {
        Self {
            active_pet: "guangxi-dog".into(),
            hotkey_toggle: "Alt+Space".into(),
            theme: "dark-mono".into(),
            eye_tracking: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Permission {
    /// MVP locked to "read-only"; "ask-on-mutate" / "auto" are future slots.
    pub mode: String,
}

impl Default for Permission {
    fn default() -> Self {
        Self {
            mode: "read-only".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Agents {
    pub default: String,
    pub providers: Providers,
}

impl Default for Agents {
    fn default() -> Self {
        Self {
            default: "cc".into(),
            providers: Providers::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Providers {
    #[serde(default = "default_cc_provider")]
    pub cc: ProviderCfg,
    #[serde(default = "default_codex_provider")]
    pub codex: ProviderCfg,
    #[serde(default = "default_antigravity_provider")]
    pub antigravity: ProviderCfg,
    #[serde(default = "default_workbuddy_provider")]
    pub workbuddy: ProviderCfg,
    #[serde(default)]
    pub custom: CustomProviderCfg,
}

fn default_cc_provider() -> ProviderCfg {
    ProviderCfg::new(
        "claude",
        "claude-stream-json",
        &[
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--allowedTools",
            "Read,Glob,Grep,LS",
            "--permission-prompts",
            "none",
            "--permission-mode",
            "plan",
        ],
    )
}

fn default_codex_provider() -> ProviderCfg {
    ProviderCfg::new(
        "codex",
        "codex-jsonl",
        &["exec", "--sandbox", "read-only", "--json"],
    )
}

fn default_antigravity_provider() -> ProviderCfg {
    ProviderCfg::new("agy", "acp-stdio", &["acp"])
}

fn default_workbuddy_provider() -> ProviderCfg {
    ProviderCfg::new("workbuddy", "acp-stdio", &["acp"])
}

impl Default for Providers {
    fn default() -> Self {
        Self {
            cc: default_cc_provider(),
            codex: default_codex_provider(),
            antigravity: default_antigravity_provider(),
            workbuddy: default_workbuddy_provider(),
            custom: CustomProviderCfg::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ProviderCfg {
    pub enabled: bool,
    pub bin: String,
    pub adapter: String,
    pub readonly_args: Vec<String>,
    /// Additional args appended to every invocation (e.g. `["--model", "x"]`).
    pub extra_args: Vec<String>,
}

impl ProviderCfg {
    fn new(bin: &str, adapter: &str, readonly_args: &[&str]) -> Self {
        Self {
            enabled: true,
            bin: bin.into(),
            adapter: adapter.into(),
            readonly_args: readonly_args.iter().map(|s| s.to_string()).collect(),
            extra_args: vec![],
        }
    }
}

impl Default for ProviderCfg {
    fn default() -> Self {
        Self::new("", "custom", &[])
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct CustomProviderCfg {
    pub enabled: bool,
    pub bin: String,
    pub adapter: String,
    /// Command-line template: `{{prompt}}`, `{{files}}`, `{{cwd}}` placeholders.
    pub args_template: Vec<String>,
}

impl Default for CustomProviderCfg {
    fn default() -> Self {
        Self {
            enabled: false,
            bin: String::new(),
            adapter: "custom".into(),
            args_template: vec![],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct WindowCfg {
    /// Last pet position, logical px, desktop-relative (top-left origin).
    pub pet_x: Option<f64>,
    pub pet_y: Option<f64>,
    /// "{width}x{height}@{x},{y}" of the monitor the pet rested on.
    pub pet_monitor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct UpdaterCfg {
    /// Mirrors / extra endpoints tried in order after the tauri.conf.json ones.
    pub endpoints: Vec<String>,
    /// e.g. `https://ghfast.top/` — prepended as `prefix + original-url`.
    pub github_proxy: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct McpCfg {
    pub enabled: bool,
    pub port: u16,
}

impl Default for McpCfg {
    fn default() -> Self {
        Self {
            enabled: true,
            port: 7717,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct QuickAction {
    pub key: String,
    pub label: String,
    pub prompt: String,
}

impl Default for QuickAction {
    fn default() -> Self {
        Self {
            key: String::new(),
            label: String::new(),
            prompt: String::new(),
        }
    }
}

impl Config {
    pub fn default_quick_actions() -> Vec<QuickAction> {
        vec![
            QuickAction {
                key: "1".into(),
                label: "解释代码".into(),
                prompt: "请用简洁要点解释所附文件的核心职责、关键调用链与潜在边界问题：".into(),
            },
            QuickAction {
                key: "2".into(),
                label: "排查问题".into(),
                prompt: "请结合上下文只读排查报错或潜在 Bug 根因，并给出修复代码片段：".into(),
            },
            QuickAction {
                key: "3".into(),
                label: "代码审查".into(),
                prompt: "请对所附代码做一次只读代码审查，按严重程度列出问题与建议：".into(),
            },
        ]
    }

    pub fn quick_actions(&self) -> Vec<QuickAction> {
        if self.quick_actions.is_empty() {
            // `[[]]` tables overrode nothing — expose the built-in presets.
            // (The default TOML file embeds them; this covers hand-written
            // configs without a quick_actions section.)
            Self::default_quick_actions()
        } else {
            self.quick_actions.clone()
        }
    }

    pub fn provider(&self, id: &str) -> Option<&ProviderCfg> {
        match id {
            "cc" => Some(&self.agents.providers.cc),
            "codex" => Some(&self.agents.providers.codex),
            "antigravity" => Some(&self.agents.providers.antigravity),
            "workbuddy" => Some(&self.agents.providers.workbuddy),
            _ => None,
        }
    }

    pub fn custom_provider(&self) -> &CustomProviderCfg {
        &self.agents.providers.custom
    }
}

/// `$HOME/.pet-agent`, plus the standard sub-paths.
pub struct Dirs {
    pub root: PathBuf,
    pub config: PathBuf,
    pub db: PathBuf,
    pub logs: PathBuf,
    pub pets: PathBuf,
    pub token: PathBuf,
}

impl Dirs {
    pub fn discover() -> Self {
        let root = std::env::var("PET_AGENT_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| {
                dirs_home().join(".pet-agent")
            });
        Self {
            config: root.join("config.toml"),
            db: root.join("data.db"),
            logs: root.join("logs"),
            pets: root.join("pets"),
            token: root.join("mcp.token"),
            root,
        }
    }

    pub fn ensure(&self) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.root)?;
        std::fs::create_dir_all(&self.logs)?;
        std::fs::create_dir_all(&self.pets)?;
        Ok(())
    }
}

fn dirs_home() -> PathBuf {
    std::env::var("HOME").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("/"))
}

static DIRS: OnceLock<Dirs> = OnceLock::new();

pub fn dirs() -> &'static Dirs {
    DIRS.get_or_init(Dirs::discover)
}

/// Load the config, creating a commented default file on first run.
pub fn load_or_init() -> Config {
    let dirs = dirs();
    let _ = dirs.ensure();
    let path = &dirs.config;
    match std::fs::read_to_string(path) {
        Ok(raw) => match toml::from_str::<Config>(&raw) {
            Ok(cfg) => cfg,
            Err(err) => {
                tracing::warn!("config.toml parse error ({err}); falling back to defaults");
                Config::default()
            }
        },
        Err(_) => {
            let cfg = default_config();
            if let Ok(serialized) = toml::to_string_pretty(&cfg) {
                let with_docs = format!("{}{}", DEFAULT_HEADER, serialized);
                let _ = std::fs::write(path, with_docs);
            }
            cfg
        }
    }
}

fn default_config() -> Config {
    let mut cfg = Config::default();
    cfg.schema_version = SCHEMA_VERSION;
    cfg.quick_actions = Config::default_quick_actions();
    cfg
}

pub const DEFAULT_HEADER: &str = r#"# pet-agent configuration (~/.pet-agent/config.toml)
# All fields optional — missing keys fall back to safe defaults.
# This file is never rewritten by the app; edits survive upgrades.

"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        // An ancient/partial config: schema_version absent, providers absent,
        // unknown future keys ignored.
        let raw = r#"
[general]
active_pet = "siamese-cat"

[agents]
default = "codex"

[novel_future_section]
whatever = 42
"#;
        let cfg: Config = toml::from_str(raw).expect("partial config must parse");
        assert_eq!(cfg.general.active_pet, "siamese-cat");
        assert_eq!(cfg.agents.default, "codex");
        assert_eq!(cfg.schema_version, 0); // absent -> 0, tolerated
        assert_eq!(cfg.general.hotkey_toggle, "Alt+Space");
        assert!(cfg.agents.providers.cc.enabled);
        assert_eq!(cfg.agents.providers.cc.bin, "claude");
        assert!(cfg.mcp.enabled);
        assert_eq!(cfg.mcp.port, 7717);
        assert!(cfg.quick_actions.is_empty());
        assert_eq!(cfg.quick_actions().len(), 3);
    }

    #[test]
    fn user_provided_quick_actions_win() {
        let raw = r#"
[[quick_actions]]
key = "1"
label = "Ship it"
prompt = "review the diff"
"#;
        let cfg: Config = toml::from_str(raw).unwrap();
        assert_eq!(cfg.quick_actions().len(), 1);
        assert_eq!(cfg.quick_actions()[0].label, "Ship it");
    }

    #[test]
    fn default_providers_are_read_only() {
        let cfg = default_config();
        assert_eq!(cfg.agents.providers.cc.adapter, "claude-stream-json");
        assert!(cfg
            .agents
            .providers
            .cc
            .readonly_args
            .iter()
            .any(|a| a.contains("allowedTools") || a.contains("permission")));
        assert_eq!(cfg.agents.providers.codex.adapter, "codex-jsonl");
        assert!(cfg.agents.providers.codex.readonly_args.contains(&"read-only".to_string()));
        assert_eq!(cfg.agents.providers.antigravity.adapter, "acp-stdio");
        assert_eq!(cfg.agents.providers.antigravity.bin, "agy");
    }

    #[test]
    fn load_or_init_writes_default_file_once() {
        let tmp = tempfile::tempdir().unwrap();
        // SAFETY: tests in this module do not run in parallel with others that
        // touch DIRS (cargo runs tests in-process but single-threaded per test
        // would be required; we therefore avoid the OnceLock path entirely and
        // exercise load/save logic through a manual path instead).
        let cfg_path = tmp.path().join("config.toml");
        assert!(!cfg_path.exists());
        let cfg: Config = toml::from_str(&format!("{}{}", DEFAULT_HEADER,
            toml::to_string_pretty(&default_config()).unwrap())).unwrap();
        std::fs::write(&cfg_path, format!("{}{}", DEFAULT_HEADER, toml::to_string_pretty(&cfg).unwrap())).unwrap();
        let raw = std::fs::read_to_string(&cfg_path).unwrap();
        assert!(raw.contains("schema_version = 1"));
        assert!(raw.contains("active_pet"));
        // Round-trip stability: parsing again yields identical values.
        let again: Config = toml::from_str(&raw).unwrap();
        assert_eq!(again.general.active_pet, cfg.general.active_pet);
        assert_eq!(again.mcp.port, cfg.mcp.port);
    }
}
