//! `/doctor` — one-shot diagnostics: PATH, CLI discovery, SQLite, updater,
//! MCP, pets. Rendered as a `DoctorReport` for the HUD.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct DoctorReport {
    pub generated_at: i64,
    pub version: String,
    pub sections: Vec<DoctorSection>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct DoctorSection {
    pub title: String,
    pub lines: Vec<DoctorLine>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct DoctorLine {
    pub label: String,
    pub value: String,
    pub status: &'static str, // ok | warn | err | info
}

pub fn build(app: &tauri::AppHandle, db: &std::sync::Arc<crate::tasks::db::Db>) -> DoctorReport {
    let dirs = crate::config::dirs();
    let cfg = crate::config::load_or_init();
    let mut sections = Vec::new();

    /* ---- 应用 ---- */
    sections.push(DoctorSection {
        title: "应用".into(),
        lines: vec![
            DoctorLine {
                label: "版本".into(),
                value: app.package_info().version.to_string(),
                status: "info",
            },
            DoctorLine {
                label: "数据目录".into(),
                value: dirs.root.to_string_lossy().to_string(),
                status: "info",
            },
            DoctorLine {
                label: "配置文件".into(),
                value: format!("{} (schema v{})", dirs.config.to_string_lossy(), cfg.schema_version),
                status: "ok",
            },
            DoctorLine {
                label: "日志".into(),
                value: dirs.logs.to_string_lossy().to_string(),
                status: "info",
            },
        ],
    });

    /* ---- 环境 ---- */
    let sniffed = crate::pathenv::sniffed_path();
    sections.push(DoctorSection {
        title: "环境 PATH".into(),
        lines: vec![
            DoctorLine {
                label: "嗅探目录数".into(),
                value: sniffed.len().to_string(),
                status: if sniffed.len() >= 4 { "ok" } else { "warn" },
            },
            DoctorLine {
                label: "目录".into(),
                value: sniffed
                    .iter()
                    .take(8)
                    .map(|d| d.to_string_lossy().to_string())
                    .collect::<Vec<_>>()
                    .join("\n"),
                status: "info",
            },
        ],
    });

    /* ---- Agent CLI ---- */
    let mut lines = Vec::new();
    for id in ["cc", "codex", "antigravity", "workbuddy"] {
        let Some(pc) = cfg.provider(id) else { continue };
        let path = crate::pathenv::resolve_bin(&pc.bin, &cfg.path_extra);
        match path {
            Some(p) => {
                let version = crate::agents::probe_version(&p);
                lines.push(DoctorLine {
                    label: id.into(),
                    value: match version {
                        Some(v) => format!("{} ({v})", p.to_string_lossy()),
                        None => p.to_string_lossy().to_string(),
                    },
                    status: "ok",
                });
            }
            None => {
                lines.push(DoctorLine {
                    label: id.into(),
                    value: format!("未找到 `{}`（未安装或不在 PATH）", pc.bin),
                    status: "warn",
                });
            }
        }
    }
    let custom = cfg.custom_provider();
    if custom.enabled && !custom.bin.is_empty() {
        let found = crate::pathenv::resolve_bin(&custom.bin, &cfg.path_extra).is_some();
        lines.push(DoctorLine {
            label: "custom".into(),
            value: if found {
                format!("{} ✓", custom.bin)
            } else {
                format!("未找到 `{}`", custom.bin)
            },
            status: if found { "ok" } else { "warn" },
        });
    }
    lines.push(DoctorLine {
        label: "默认 Agent".into(),
        value: cfg.agents.default.clone(),
        status: "info",
    });
    lines.push(DoctorLine {
        label: "权限模式".into(),
        value: format!("{}（MVP 锁定只读）", cfg.permission.mode),
        status: "ok",
    });
    sections.push(DoctorSection { title: "Agent CLI".into(), lines });

    /* ---- 存储 ---- */
    let wal_ok = db.with(|c| {
        c.query_row::<String, _, _>("PRAGMA journal_mode", [], |r| r.get(0))
            .map(|m| m.eq_ignore_ascii_case("wal"))
            .unwrap_or(false)
    });
    let counts = db.with(|c| {
        (
            c.query_row::<i64, _, _>("SELECT COUNT(*) FROM sessions", [], |r| r.get(0)).unwrap_or(0),
            c.query_row::<i64, _, _>("SELECT COUNT(*) FROM todos", [], |r| r.get(0)).unwrap_or(0),
            c.query_row::<i64, _, _>(
                "SELECT COUNT(*) FROM reminders WHERE status = 'pending'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0),
        )
    });
    sections.push(DoctorSection {
        title: "存储".into(),
        lines: vec![
            DoctorLine {
                label: "SQLite".into(),
                value: format!("{} (WAL: {})", db.path().display(), if wal_ok { "on" } else { "off" }),
                status: if wal_ok { "ok" } else { "err" },
            },
            DoctorLine {
                label: "迁移版本".into(),
                value: format!("user_version = {}", db.user_version()),
                status: if db.user_version() == crate::tasks::db::MIGRATIONS.len() as i64 { "ok" } else { "warn" },
            },
            DoctorLine {
                label: "数据量".into(),
                value: format!("会话 {} · 待办 {} · 待提醒 {}", counts.0, counts.1, counts.2),
                status: "info",
            },
        ],
    });

    /* ---- 更新 ---- */
    let pubkey_set = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|p| p.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let proxy = if cfg.updater.github_proxy.is_empty() {
        "未配置（可设置 github_proxy 加速）".to_string()
    } else {
        cfg.updater.github_proxy.clone()
    };
    sections.push(DoctorSection {
        title: "自动更新".into(),
        lines: vec![
            DoctorLine {
                label: "签名公钥".into(),
                value: if pubkey_set { "已配置".into() } else { "未配置（发布前需 tauri signer generate）".into() },
                status: if pubkey_set { "ok" } else { "warn" },
            },
            DoctorLine {
                label: "代理".into(),
                value: proxy,
                status: "info",
            },
        ],
    });

    /* ---- MCP ---- */
    sections.push(DoctorSection {
        title: "Local MCP".into(),
        lines: vec![
            DoctorLine {
                label: "监听".into(),
                value: if cfg.mcp.enabled {
                    format!("127.0.0.1:{} ✓", cfg.mcp.port)
                } else {
                    "已禁用".into()
                },
                status: if cfg.mcp.enabled { "ok" } else { "warn" },
            },
            DoctorLine {
                label: "Token".into(),
                value: dirs.token.to_string_lossy().to_string(),
                status: if dirs.token.exists() { "ok" } else { "warn" },
            },
            DoctorLine {
                label: "工具".into(),
                value: crate::mcp::TOOLS.join(", "),
                status: "info",
            },
        ],
    });

    /* ---- 宠物 ---- */
    let builtin = crate::pets::builtin_manifests();
    let user = crate::pets::scan_user_pets();
    let mut lines: Vec<DoctorLine> = builtin
        .iter()
        .map(|m| DoctorLine {
            label: m.id.clone(),
            value: format!("内置 · {}", m.engine),
            status: "ok",
        })
        .collect();
    for info in &user {
        lines.push(DoctorLine {
            label: info
                .manifest
                .as_ref()
                .map(|m| m.id.clone())
                .unwrap_or_else(|| "?".into()),
            value: info.error.clone().unwrap_or_else(|| format!("用户皮肤 · {}", info.dir.clone().unwrap_or_default())),
            status: if info.error.is_some() { "warn" } else { "ok" },
        });
    }
    lines.push(DoctorLine {
        label: "当前宠物".into(),
        value: cfg.general.active_pet.clone(),
        status: "info",
    });
    sections.push(DoctorSection { title: "宠物".into(), lines });

    DoctorReport {
        generated_at: chrono::Utc::now().timestamp_millis(),
        version: app.package_info().version.to_string(),
        sections,
    }
}
