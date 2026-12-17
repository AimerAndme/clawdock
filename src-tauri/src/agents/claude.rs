//! `cc` (Claude Code) adapter — headless read-only analysis over Stream-JSON.
//!
//! Read-only policy: `--allowedTools "Read,Glob,Grep,LS"` whitelists read tools,
//! `--permission-prompts none` auto-denies anything that would prompt, so the
//! CLI cannot mutate the workspace even with a generous user setup.

use super::types::{Outcome, Parsed};
use serde_json::Value;

pub fn readonly_args(resume_sid: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-p".into(),
        "--output-format".into(),
        "stream-json".into(),
        "--verbose".into(),
        "--include-partial-messages".into(),
        "--allowedTools".into(),
        "Read,Glob,Grep,LS".into(),
        "--permission-prompts".into(),
        "none".into(),
        "--permission-mode".into(),
        "plan".into(),
    ];
    if let Some(sid) = resume_sid {
        args.push("--resume".into());
        args.push(sid.into());
    }
    args
}

/// Parser for `--output-format stream-json` NDJSON.
#[derive(Default)]
pub struct ClaudeStreamParser {
    /// Text of the final assistant message, for persistence.
    pub result_text: Option<String>,
}

impl ClaudeStreamParser {
    pub fn feed(&mut self, line: &str) -> Vec<Parsed> {
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else {
            return vec![];
        };
        let mut out = vec![];
        match v.get("type").and_then(|t| t.as_str()) {
            Some("system") if v.get("subtype").and_then(|s| s.as_str()) == Some("init") => {
                if let Some(sid) = v.get("session_id").and_then(|s| s.as_str()) {
                    out.push(Parsed::ExternalSid(sid.to_string()));
                }
            }
            Some("stream_event") => {
                // {"event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"..."}}}
                if let Some(delta) = v
                    .pointer("/event/delta")
                    .filter(|d| d.get("type").and_then(|t| t.as_str()) == Some("text_delta"))
                    .and_then(|d| d.get("text"))
                    .and_then(|t| t.as_str())
                {
                    if !delta.is_empty() {
                        out.push(Parsed::text(delta));
                    }
                }
            }
            Some("assistant") => {
                // tool_use blocks → ToolActivity (deltas carry the prose)
                if let Some(blocks) = v.pointer("/message/content").and_then(|c| c.as_array()) {
                    for block in blocks {
                        if block.get("type").and_then(|t| t.as_str()) == Some("tool_use") {
                            let tool = block.get("name").and_then(|n| n.as_str()).unwrap_or("tool");
                            let target = summarize_tool_input(block.get("input"));
                            out.push(Parsed::Stream(super::types::AgentStreamEvent::ToolActivity {
                                tool: tool.to_string(),
                                target,
                            }));
                        }
                    }
                }
            }
            Some("result") => {
                let is_error = v.get("is_error").and_then(|b| b.as_bool()).unwrap_or(false)
                    || v.get("subtype").and_then(|s| s.as_str()) == Some("error_during_execution");
                let duration_ms = v.get("duration_ms").and_then(|d| d.as_u64()).unwrap_or(0);
                self.result_text = v
                    .get("result")
                    .and_then(|r| r.as_str())
                    .map(|s| s.to_string());
                if is_error {
                    let message = v
                        .get("result")
                        .or_else(|| v.get("error"))
                        .and_then(|r| r.as_str())
                        .unwrap_or("claude CLI 执行失败")
                        .to_string();
                    out.push(Parsed::Finished(Outcome::Failed {
                        code: "cli_error".into(),
                        message,
                        hint: Some("运行 /doctor 检查 claude 登录状态与版本".into()),
                    }));
                } else {
                    out.push(Parsed::Finished(Outcome::Done {
                        external_sid: v
                            .get("session_id")
                            .and_then(|s| s.as_str())
                            .map(|s| s.to_string()),
                        duration_ms,
                    }));
                }
            }
            _ => {}
        }
        out
    }
}

fn summarize_tool_input(input: Option<&Value>) -> String {
    let v = match input {
        Some(v) => v,
        None => return String::new(),
    };
    for key in ["file_path", "path", "pattern", "command", "query", "url"] {
        if let Some(s) = v.get(key).and_then(|s| s.as_str()) {
            return s.chars().take(120).collect();
        }
    }
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_init_session_id() {
        let mut p = ClaudeStreamParser::default();
        let out = p.feed(r#"{"type":"system","subtype":"init","session_id":"abc-123"}"#);
        assert!(matches!(out.as_slice(), [Parsed::ExternalSid(s)] if s == "abc-123"));
    }

    #[test]
    fn parses_stream_deltas_and_tool_activity() {
        let mut p = ClaudeStreamParser::default();
        let out = p.feed(
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"你好"}}}"#,
        );
        assert!(matches!(out.as_slice(), [Parsed::Stream(_)]));

        let out = p.feed(
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"src/main.rs"}}]}}"#,
        );
        match &out[0] {
            Parsed::Stream(super::super::types::AgentStreamEvent::ToolActivity { tool, target }) => {
                assert_eq!(tool, "Read");
                assert_eq!(target, "src/main.rs");
            }
            other => panic!("unexpected: {other:?}"),
        }
    }

    #[test]
    fn parses_success_result() {
        let mut p = ClaudeStreamParser::default();
        let out = p.feed(
            r#"{"type":"result","subtype":"success","is_error":false,"result":"结论","duration_ms":1234,"session_id":"abc"}"#,
        );
        assert!(matches!(
            out.as_slice(),
            [Parsed::Finished(Outcome::Done { external_sid: Some(sid), duration_ms: 1234 })] if sid == "abc"
        ));
        assert_eq!(p.result_text.as_deref(), Some("结论"));
    }

    #[test]
    fn parses_error_result() {
        let mut p = ClaudeStreamParser::default();
        let out = p.feed(
            r#"{"type":"result","subtype":"error_during_execution","is_error":true,"result":"api key missing","duration_ms":10}"#,
        );
        assert!(matches!(
            out.as_slice(),
            [Parsed::Finished(Outcome::Failed { .. })]
        ));
    }

    #[test]
    fn ignores_non_json_lines() {
        let mut p = ClaudeStreamParser::default();
        assert!(p.feed("not json at all").is_empty());
        assert!(p.feed("").is_empty());
        assert!(p.feed(r#"{"type":"unknown_thing"}"#).is_empty());
    }
}
