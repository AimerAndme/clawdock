//! Local MCP server (TECHNICAL_DESIGN.md §6.6): Streamable-HTTP JSON-RPC on
//! `127.0.0.1:<port>` only, Bearer-token auth (`~/.pet-agent/mcp.token`, 0600),
//! Origin-header allowlist to block DNS-rebinding/CSRF from web pages.
//!
//! Tools: `pet_notify`, `pet_todo_add`, `pet_todo_list`, `pet_reminder_add`.
//! Also usable from the CLI: `pet-agent mcp-notify "text"` (reads the token
//! file and POSTs to the same endpoint — the "命令行/本地调用入口").

use crate::tasks::db::Db;
use serde_json::{json, Value};
use std::io::Write;
use std::sync::Arc;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tiny_http::{Header, Method, Response, Server};

pub const TOOLS: &[&str] = &["pet_notify", "pet_todo_add", "pet_todo_list", "pet_reminder_add"];

/// Origins the Tauri webviews may come from (dev server included).
const ALLOWED_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:1420",
];

pub fn ensure_token() -> Result<String, String> {
    let path = crate::config::dirs().token.clone();
    if let Ok(tok) = std::fs::read_to_string(&path) {
        let tok = tok.trim().to_string();
        if tok.len() >= 32 {
            return Ok(tok);
        }
    }
    let tok = uuid::Uuid::new_v4().to_string().replace('-', "");
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut f = std::fs::File::create(&path).map_err(|e| format!("创建 mcp.token 失败: {e}"))?;
    f.write_all(tok.as_bytes()).map_err(|e| e.to_string())?;
    drop(f);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(tok)
}

pub struct McpServer {
    pub running: Mutex<bool>,
}

pub fn spawn(app: AppHandle, db: Arc<Db>) -> Result<(), String> {
    let cfg = crate::config::load_or_init();
    if !cfg.mcp.enabled {
        tracing::info!("local MCP server disabled by config");
        return Ok(());
    }
    let port = cfg.mcp.port;
    let token = ensure_token()?;

    let server = Server::http(format!("127.0.0.1:{port}")).map_err(|e| format!("MCP 绑定失败: {e}"))?;
    app.manage(McpServer { running: Mutex::new(true) });
    std::thread::Builder::new()
        .name("mcp-server".into())
        .spawn(move || loop {
            match server.recv() {
                Ok(request) => {
                    if let Err(err) = handle(request, &app, &db, &token) {
                        tracing::warn!("MCP request failed: {err}");
                    }
                }
                Err(err) => {
                    tracing::warn!("MCP server stopped: {err}");
                    break;
                }
            }
        })
        .map_err(|e| format!("MCP 线程启动失败: {e}"))?;
    tracing::info!("local MCP server listening on 127.0.0.1:{port}");
    Ok(())
}

fn handle(
    mut request: tiny_http::Request,
    app: &AppHandle,
    db: &Arc<Db>,
    token: &str,
) -> Result<(), String> {
    let url = request.url().to_string();
    let method = request.method().clone();

    // Origin check (DNS rebinding / drive-by CSRF): browsers always attach
    // Origin on cross-site POSTs; our webviews use the allowed origins.
    let origin = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Origin"))
        .map(|h| h.value.as_str().to_string());
    if let Some(origin) = &origin {
        if !ALLOWED_ORIGINS.iter().any(|a| a == origin) {
            let body = json!({ "error": "forbidden origin" }).to_string();
            return respond(request, 403, &body);
        }
    }

    // Token check for everything except a plain health probe.
    if url.trim_end_matches('/') != "/health" {
        let auth = request
            .headers()
            .iter()
            .find(|h| h.field.equiv("Authorization"))
            .map(|h| h.value.as_str().to_string())
            .unwrap_or_default();
        let supplied = auth.strip_prefix("Bearer ").unwrap_or("").trim();
        if supplied.is_empty() || !constant_time_eq(supplied.as_bytes(), token.as_bytes()) {
            return respond(request, 401, r#"{"error":"unauthorized"}"#);
        }
    }

    if url.trim_end_matches('/') == "/health" {
        return respond(request, 200, r#"{"ok":true}"#);
    }

    if method != Method::Post {
        // Streamable HTTP transport: GET would open an SSE stream; we support
        // request/response JSON only.
        return respond(request, 405, r#"{"error":"POST JSON-RPC to /mcp"}"#);
    }

    let mut body = String::new();
    request
        .as_reader()
        .read_to_string(&mut body)
        .map_err(|e| e.to_string())?;
    let payload: Value = serde_json::from_str(&body)
        .map_err(|e| format!("invalid JSON-RPC body: {e}"))?;

    // Batch or single; notifications (no id) → 202.
    match payload {
        Value::Array(items) => {
            let mut out = Vec::new();
            for item in items {
                if let Some(resp) = dispatch_one(item, app, db) {
                    out.push(resp);
                }
            }
            if out.is_empty() {
                respond(request, 202, "")
            } else {
                respond(request, 200, &Value::Array(out).to_string())
            }
        }
        item @ Value::Object(_) => {
            if item.get("id").is_none() {
                let _ = dispatch_one(item, app, db); // run for side effects
                respond(request, 202, "")
            } else {
                let resp = dispatch_one(item, app, db)
                    .unwrap_or_else(|| json!({ "jsonrpc": "2.0", "id": null,
                        "error": { "code": -32600, "message": "invalid request" } }));
                respond(request, 200, &resp.to_string())
            }
        }
        _ => respond(request, 400, r#"{"error":"invalid body"}"#),
    }
}

fn dispatch_one(item: Value, app: &AppHandle, db: &Arc<Db>) -> Option<Value> {
    use tauri::Emitter;
    let id = item.get("id").cloned();
    let method = item.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
    let params = item.get("params").cloned().unwrap_or(json!({}));

    let result = match method.as_str() {
        "initialize" => Ok(json!({
            "protocolVersion": "2025-03-26",
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "pet-agent", "version": env!("CARGO_PKG_VERSION") }
        })),
        "ping" => Ok(json!({})),
        "notifications/initialized" => return None,
        "tools/list" => Ok(json!({
            "tools": [
                {
                    "name": "pet_notify",
                    "description": "驱动桌宠状态并弹出 HUD 提示气泡",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "message": { "type": "string", "description": "提示内容" },
                            "state": { "type": "string", "enum": ["idle","thinking","done","error","remind"] },
                            "duration_ms": { "type": "integer", "description": "提示显示时长(毫秒)" }
                        },
                        "required": ["message"]
                    }
                },
                {
                    "name": "pet_todo_add",
                    "description": "向桌宠待办清单添加一条 /t 待办",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "content": { "type": "string" },
                            "context_path": { "type": "string" }
                        },
                        "required": ["content"]
                    }
                },
                {
                    "name": "pet_todo_list",
                    "description": "读取桌宠待办清单",
                    "inputSchema": { "type": "object", "properties": {} }
                },
                {
                    "name": "pet_reminder_add",
                    "description": "添加定时提醒（支持 25m / 2h / 17:30 / daily 09:00 表达式）",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "message": { "type": "string" },
                            "when": { "type": "string", "description": "25m | 2h | 17:30 | daily 09:00" }
                        },
                        "required": ["message", "when"]
                    }
                }
            ]
        })),
        "tools/call" => {
            let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            let res: Result<Value, String> = match name {
                "pet_notify" => {
                    let message = args.get("message").and_then(|m| m.as_str()).unwrap_or("").to_string();
                    let state = args.get("state").and_then(|s| s.as_str()).unwrap_or("done").to_string();
                    let _ = app.emit("hud://mcp-notify", json!({ "message": message, "state": state }));
                    if state != "idle" {
                        let _ = app.emit("pet://state", json!({ "state": state, "payload": { "source": "mcp" } }));
                    }
                    Ok(json!({ "content": [ { "type": "text", "text": "ok" } ] }))
                }
                "pet_todo_add" => {
                    let content = args.get("content").and_then(|c| c.as_str()).unwrap_or("").to_string();
                    if content.is_empty() {
                        Err("content 不能为空".into())
                    } else {
                        let ctx = args.get("context_path").and_then(|c| c.as_str()).map(|s| s.to_string());
                        let id = db.add_todo(&content, ctx.as_deref(), 0);
                        let _ = app.emit("hud://refresh-tasks", json!({ "reason": "mcp" }));
                        Ok(json!({ "content": [ { "type": "text", "text": format!("todo #{id} 已添加") } ] }))
                    }
                }
                "pet_todo_list" => {
                    let todos = db.list_todos();
                    let text = if todos.is_empty() {
                        "(empty)".to_string()
                    } else {
                        todos
                            .iter()
                            .map(|t| format!("[{}] #{} {}", if t.done { "x" } else { " " }, t.id, t.content))
                            .collect::<Vec<_>>()
                            .join("\n")
                    };
                    Ok(json!({ "content": [ { "type": "text", "text": text } ] }))
                }
                "pet_reminder_add" => {
                    let message = args.get("message").and_then(|m| m.as_str()).unwrap_or("").to_string();
                    let when = args.get("when").and_then(|w| w.as_str()).unwrap_or("").to_string();
                    let now = chrono::Utc::now().timestamp_millis();
                    match crate::tasks::reminders::parse_expression(&when, now) {
                        Ok((trigger_at, cron)) => {
                            let id = db.add_reminder(&message, trigger_at, cron.as_deref());
                            let _ = app.emit("hud://refresh-tasks", json!({ "reason": "mcp" }));
                            Ok(json!({ "content": [ { "type": "text", "text": format!("reminder #{id} scheduled") } ] }))
                        }
                        Err(e) => Err(e),
                    }
                }
                other => Err(format!("unknown tool: {other}")),
            };
            Ok(res.unwrap_or_else(|err| {
                json!({
                    "content": [ { "type": "text", "text": err } ],
                    "isError": true
                })
            }))
        }
        other => Err(format!("method not found: {other}")),
    };

    let id = id.unwrap_or(Value::Null);
    Some(match result {
        Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
        Err(e) => json!({ "jsonrpc": "2.0", "id": id,
            "error": { "code": -32601, "message": e } }),
    })
}

fn respond(request: tiny_http::Request, code: u16, body: &str) -> Result<(), String> {
    let mut response = Response::from_string(body).with_status_code(code);
    response.add_header(Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap());
    request
        .respond(response)
        .map_err(|e| format!("respond failed: {e}"))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/* ------------------------------------------------------------------ */
/* CLI entry: `pet-agent mcp-notify "..."`                             */
/* ------------------------------------------------------------------ */

pub fn cli_notify(message: &str, port: u16) -> Result<(), String> {
    let token = std::fs::read_to_string(crate::config::dirs().token.clone())
        .map_err(|_| "未找到 mcp.token（先启动桌宠一次）".to_string())?;
    let token = token.trim().to_string();
    let body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": "pet_notify",
            "arguments": { "message": message, "state": "remind" }
        }
    })
    .to_string();

    let output = std::process::Command::new("curl")
        .args([
            "-s",
            "-o",
            "/dev/null",
            "-w",
            "%{http_code}",
            "-X",
            "POST",
            &format!("http://127.0.0.1:{port}/mcp"),
            "-H",
            "Content-Type: application/json",
            "-H",
            &format!("Authorization: Bearer {token}"),
            "--data",
            &body,
        ])
        .output()
        .map_err(|e| e.to_string())?;
    let code = String::from_utf8_lossy(&output.stdout).to_string();
    if code == "200" {
        Ok(())
    } else {
        Err(format!("MCP 调用返回 {code}"))
    }
}
