//! ACP (Agent Client Protocol) stdio driver — shared by `antigravity` (agy) and
//! `workbuddy`.
//!
//! Newline-delimited JSON-RPC 2.0 over the child's stdio. The client declares
//! **no** fs/terminal capabilities and answers every agent-side write/execute
//! request with `"Read-only mode active"` — the gateway-level deny required by
//! TECHNICAL_DESIGN.md §2.2 (Policy::ReadOnly).

use super::types::{AgentStreamEvent, Outcome, Parsed, PromptRequest};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::process::{ChildStdin, ChildStdout};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const DENY_CODE: i64 = -32000;

/// Compose the user turn: prompt text + read-only attachment manifest.
pub fn prompt_text(req: &PromptRequest) -> String {
    let mut text = req.prompt.clone();
    let manifest = crate::guard::render_manifest(&req.attachments);
    if !manifest.is_empty() {
        text.push_str(&manifest);
    }
    text
}

fn next_id(counter: &mut u64) -> u64 {
    *counter += 1;
    *counter
}

/// `session/set_model` request (ACP extension) — switches the session's model
/// server-side. Best-effort: servers that do not implement it answer with an
/// error we log and ignore.
pub fn set_model_request(id: u64, session_id: &str, model: &str) -> Value {
    json!({
        "jsonrpc": "2.0", "id": id, "method": "session/set_model",
        "params": { "sessionId": session_id, "modelId": model }
    })
}

fn send(stdin: &mut ChildStdin, v: &Value) -> Result<(), String> {
    let line = serde_json::to_string(v).map_err(|e| e.to_string())?;
    stdin
        .write_all(line.as_bytes())
        .and_then(|_| stdin.write_all(b"\n"))
        .and_then(|_| stdin.flush())
        .map_err(|e| format!("ACP stdin write failed: {e}"))
}

/// Classify an incoming ACP line into runner events / replies.
#[derive(Debug)]
pub enum Incoming {
    Ignore,
    Delta(String),
    ToolActivity { tool: String, target: String },
    /// Agent→client request; `reply` must be sent back verbatim.
    Request { id: Value, reply: Value },
    /// Response to *our* request with this id.
    Response { id: u64, result: Option<Value>, error: Option<Value> },
}

/// Pure line classifier — unit-testable without a process.
pub fn classify_line(line: &str) -> Incoming {
    let Ok(v) = serde_json::from_str::<Value>(line.trim()) else {
        return Incoming::Ignore;
    };
    if let Some(method) = v.get("method").and_then(|m| m.as_str()) {
        let id = v.get("id").cloned();
        match (method, id) {
            ("session/update", _) => {
                let update = v.pointer("/params/update");
                match update.and_then(|u| u.get("sessionUpdate")).and_then(|s| s.as_str()) {
                    Some("agent_message_chunk") => {
                        let text = update
                            .and_then(|u| u.pointer("/content/text"))
                            .and_then(|t| t.as_str())
                            .unwrap_or("");
                        if !text.is_empty() {
                            Incoming::Delta(text.to_string())
                        } else {
                            Incoming::Ignore
                        }
                    }
                    Some("tool_call") | Some("tool_call_update") => {
                        let title = update
                            .and_then(|u| u.get("title"))
                            .and_then(|t| t.as_str())
                            .unwrap_or("");
                        let kind = update
                            .and_then(|u| u.get("kind"))
                            .and_then(|k| k.as_str())
                            .unwrap_or("tool");
                        Incoming::ToolActivity {
                            tool: kind.to_string(),
                            target: title.chars().take(120).collect(),
                        }
                    }
                    _ => Incoming::Ignore,
                }
            }
            (m, Some(id)) => {
                // Any agent→client call that could mutate is refused.
                let reply = match m {
                    "session/request_permission" => json!({
                        "jsonrpc": "2.0", "id": id,
                        "result": { "outcome": { "outcome": "cancelled" } }
                    }),
                    _ => json!({
                        "jsonrpc": "2.0", "id": id,
                        "error": { "code": DENY_CODE, "message": "Read-only mode active" }
                    }),
                };
                Incoming::Request { id, reply }
            }
            _ => Incoming::Ignore,
        }
    } else if let Some(id) = v.get("id").and_then(|i| i.as_u64()) {
        let result = v.get("result").filter(|r| !r.is_null()).cloned();
        let error = v.get("error").cloned();
        Incoming::Response { id, result, error }
    } else {
        Incoming::Ignore
    }
}

/// Run one prompt turn against a freshly spawned ACP server.
/// Returns the outcome; the child is always torn down afterwards.
pub fn run_prompt(
    stdin: &mut ChildStdin,
    stdout: ChildStdout,
    req: &PromptRequest,
    abort: Arc<AtomicBool>,
    mut emit: impl FnMut(Parsed),
) -> Result<Outcome, String> {
    let mut reader = BufReader::new(stdout);
    let mut idc: u64 = 0;
    let mut line = String::new();

    // -- initialize ---------------------------------------------------------
    let init_id = next_id(&mut idc);
    send(
        stdin,
        &json!({
            "jsonrpc": "2.0", "id": init_id, "method": "initialize",
            "params": { "protocolVersion": 1, "clientCapabilities": {
                "fs": { "readTextFile": false, "writeTextFile": false },
                "terminal": false
            }}
        }),
    )?;
    let init_result = wait_response(&mut reader, stdin, &mut line, init_id, &abort, &mut emit)?;
    if let Some(err) = init_result.error {
        return Err(format!("ACP initialize failed: {err}"));
    }

    // -- session new / load -------------------------------------------------
    let sess_id = next_id(&mut idc);
    let method = if req.external_sid.is_some() { "session/load" } else { "session/new" };
    let mut params = json!({ "cwd": req.cwd, "mcpServers": [] });
    if let Some(sid) = &req.external_sid {
        params["sessionId"] = json!(sid);
    }
    send(stdin, &json!({ "jsonrpc": "2.0", "id": sess_id, "method": method, "params": params }))?;
    let sess_result = wait_response(&mut reader, stdin, &mut line, sess_id, &abort, &mut emit)?;
    if let Some(err) = sess_result.error {
        return Err(format!("ACP {method} failed: {err}"));
    }
    let acp_session_id = sess_result
        .result
        .as_ref()
        .and_then(|r| r.get("sessionId"))
        .and_then(|s| s.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "ACP session response missing sessionId".to_string())?;
    emit(Parsed::ExternalSid(acp_session_id.clone()));

    // -- optional model switch (best-effort) ---------------------------------
    if let Some(model) = req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
    {
        let mid = next_id(&mut idc);
        send(stdin, &set_model_request(mid, &acp_session_id, model))?;
        let model_result = wait_response(&mut reader, stdin, &mut line, mid, &abort, &mut emit)?;
        if let Some(err) = model_result.error {
            // Not every ACP server implements session/set_model — never block.
            tracing::warn!("ACP session/set_model ignored for `{model}`: {err}");
        }
    }

    // -- prompt -------------------------------------------------------------
    let prompt_id = next_id(&mut idc);
    send(
        stdin,
        &json!({
            "jsonrpc": "2.0", "id": prompt_id, "method": "session/prompt",
            "params": { "sessionId": acp_session_id,
                        "prompt": [ { "type": "text", "text": prompt_text(req) } ] }
        }),
    )?;
    let prompt_result = wait_response(&mut reader, stdin, &mut line, prompt_id, &abort, &mut emit)?;
    if abort.load(Ordering::Relaxed) {
        return Ok(Outcome::Failed {
            code: "aborted".into(),
            message: "已中断".into(),
            hint: None,
        });
    }
    if let Some(err) = prompt_result.error {
        return Ok(Outcome::Failed {
            code: "cli_error".into(),
            message: err,
            hint: Some("运行 /doctor 检查该 CLI 的登录状态".into()),
        });
    }
    Ok(Outcome::Done {
        external_sid: Some(acp_session_id),
        duration_ms: 0,
    })
}

struct RpcResult {
    result: Option<Value>,
    error: Option<String>,
}

fn wait_response(
    reader: &mut BufReader<ChildStdout>,
    stdin: &mut ChildStdin,
    line: &mut String,
    id: u64,
    abort: &AtomicBool,
    emit: &mut impl FnMut(Parsed),
) -> Result<RpcResult, String> {
    loop {
        if abort.load(Ordering::Relaxed) {
            return Err("__aborted__".into());
        }
        line.clear();
        let n = reader
            .read_line(line)
            .map_err(|e| format!("ACP stdout read failed: {e}"))?;
        if n == 0 {
            return Err(if abort.load(Ordering::Relaxed) {
                "__aborted__".into()
            } else {
                "ACP server closed the stream before answering".into()
            });
        }
        match classify_line(line) {
            Incoming::Ignore => {}
            Incoming::Delta(text) => emit(Parsed::text(&text)),
            Incoming::ToolActivity { tool, target } => emit(Parsed::Stream(
                AgentStreamEvent::ToolActivity { tool, target },
            )),
            Incoming::Request { reply, .. } => {
                send(stdin, &reply)?;
            }
            Incoming::Response { id: rid, result, error } => {
                if rid == id {
                    return Ok(RpcResult {
                        result,
                        error: error
                            .as_ref()
                            .and_then(|e| {
                                e.get("message").and_then(|m| m.as_str())
                            })
                            .map(|m| m.to_string()),
                    });
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn message_chunks_become_deltas() {
        let line = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"片段1"}}}}"#;
        match classify_line(line) {
            Incoming::Delta(t) => assert_eq!(t, "片段1"),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn tool_calls_surface_activity() {
        let line = r#"{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"tool_call","title":"Reading src/main.rs","kind":"read"}}}"#;
        match classify_line(line) {
            Incoming::ToolActivity { tool, target } => {
                assert_eq!(tool, "read");
                assert_eq!(target, "Reading src/main.rs");
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn write_requests_are_denied() {
        let line = r#"{"jsonrpc":"2.0","id":7,"method":"fs/write_text_file","params":{"path":"/etc/hosts","content":"evil"}}"#;
        match classify_line(line) {
            Incoming::Request { reply, .. } => {
                assert_eq!(reply["id"], 7);
                assert_eq!(reply["error"]["message"], "Read-only mode active");
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn terminal_requests_are_denied() {
        let line = r#"{"jsonrpc":"2.0","id":8,"method":"terminal/create","params":{}}"#;
        match classify_line(line) {
            Incoming::Request { reply, .. } => {
                assert_eq!(reply["error"]["code"], DENY_CODE);
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn permission_requests_are_cancelled() {
        let line = r#"{"jsonrpc":"2.0","id":9,"method":"session/request_permission","params":{"options":[{"optionId":"allow","name":"Allow"}]}}"#;
        match classify_line(line) {
            Incoming::Request { reply, .. } => {
                assert_eq!(reply["result"]["outcome"]["outcome"], "cancelled");
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn responses_are_matched_by_id() {
        match classify_line(r#"{"jsonrpc":"2.0","id":3,"result":{"sessionId":"s1"}}"#) {
            Incoming::Response { id, result, error } => {
                assert_eq!(id, 3);
                assert_eq!(result.unwrap()["sessionId"], "s1");
                assert!(error.is_none());
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn set_model_request_has_standard_shape() {
        let v = set_model_request(6, "sess-1", "gemini-2.5-pro");
        assert_eq!(v["jsonrpc"], "2.0");
        assert_eq!(v["id"], 6);
        assert_eq!(v["method"], "session/set_model");
        assert_eq!(v["params"]["sessionId"], "sess-1");
        assert_eq!(v["params"]["modelId"], "gemini-2.5-pro");
        // an error reply still classifies as a plain response (warn & go on)
        match classify_line(
            r#"{"jsonrpc":"2.0","id":6,"error":{"code":-32601,"message":"method not found"}}"#,
        ) {
            Incoming::Response { id, error, .. } => {
                assert_eq!(id, 6);
                assert!(error.is_some());
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn prompt_text_appends_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("app.ts");
        std::fs::write(&f, b"const a = 1;\nconst b = 2;\n").unwrap();
        let req = PromptRequest {
            provider: "antigravity".into(),
            prompt: "解释这个文件".into(),
            attachments: vec![crate::guard::classify(&f)],
            cwd: dir.path().to_string_lossy().to_string(),
            external_sid: None,
            session_id: None,
            unlocked: vec![],
            model: None,
        };
        let t = prompt_text(&req);
        assert!(t.starts_with("解释这个文件"));
        assert!(t.contains("app.ts"));
    }
}
