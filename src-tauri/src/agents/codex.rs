//! `codex` (OpenAI Codex CLI) adapter — `codex exec` headless JSONL events.
//!
//! Read-only policy: `--sandbox read-only` blocks writes and network mutations
//! at the CLI's own sandbox level.

use super::types::{chunk_text, AgentStreamEvent, Outcome, Parsed};
use serde_json::Value;

pub fn readonly_args(resume_sid: Option<&str>, cwd_is_git: bool, model: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = vec!["exec".into()];
    // `-m` is an `exec`-level option and must precede the `resume` subcommand.
    if let Some(m) = model.map(str::trim).filter(|m| !m.is_empty()) {
        args.push("-m".into());
        args.push(m.to_string());
    }
    if let Some(sid) = resume_sid {
        args.push("resume".into());
        args.push(sid.into());
    }
    args.push("--sandbox".into());
    args.push("read-only".into());
    args.push("--json".into());
    if !cwd_is_git {
        args.push("--skip-git-repo-check".into());
    }
    args
}

#[derive(Default)]
pub struct CodexJsonlParser {
    pub final_text: Option<String>,
}

impl CodexJsonlParser {
    pub fn feed(&mut self, line: &str) -> Vec<Parsed> {
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else {
            return vec![];
        };
        let mut out = vec![];
        match v.get("type").and_then(|t| t.as_str()) {
            Some("thread.started") => {
                if let Some(id) = v
                    .get("thread_id")
                    .or_else(|| v.get("session_id"))
                    .and_then(|s| s.as_str())
                {
                    out.push(Parsed::ExternalSid(id.to_string()));
                }
            }
            Some("item.started") | Some("item.updated") => {
                if let Some(item) = v.get("item") {
                    if let Some(ev) = item_activity(Some(item)) {
                        out.push(Parsed::Stream(ev));
                    }
                }
            }
            Some("item.completed") => {
                if let Some(item) = v.get("item") {
                    if let Some(ev) = item_activity(Some(item)) {
                        out.push(Parsed::Stream(ev));
                    }
                    if item.get("type").and_then(|t| t.as_str()) == Some("agent_message") {
                        if let Some(text) = item.get("text").and_then(|t| t.as_str()) {
                            self.final_text = Some(text.to_string());
                            out.extend(chunk_text(text, 80));
                        }
                    }
                }
            }
            Some("turn.completed") => {
                out.push(Parsed::Finished(Outcome::Done {
                    external_sid: v
                        .get("thread_id")
                        .and_then(|s| s.as_str())
                        .map(|s| s.to_string()),
                    duration_ms: v.get("duration_ms").and_then(|d| d.as_u64()).unwrap_or(0),
                }));
            }
            Some("turn.failed") => {
                let message = v
                    .pointer("/error/message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("codex turn failed")
                    .to_string();
                out.push(Parsed::Finished(Outcome::Failed {
                    code: "cli_error".into(),
                    message,
                    hint: Some("运行 /doctor 检查 codex 登录状态".into()),
                }));
            }
            Some("error") => {
                let message = v
                    .get("message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("codex error")
                    .to_string();
                out.push(Parsed::Finished(Outcome::Failed {
                    code: "cli_error".into(),
                    message,
                    hint: None,
                }));
            }
            _ => {}
        }
        out
    }
}

fn item_activity(item: Option<&Value>) -> Option<AgentStreamEvent> {
    let item = item?;
    let kind = item.get("type").and_then(|t| t.as_str())?;
    let (tool, target) = match kind {
        "command_execution" => (
            "shell",
            item.get("command")
                .and_then(|c| c.as_str())
                .unwrap_or("")
                .chars()
                .take(120)
                .collect::<String>(),
        ),
        "file_change" => (
            "file",
            item.get("changes")
                .and_then(|c| c.as_array())
                .and_then(|a| a.first())
                .and_then(|c| c.get("path"))
                .and_then(|p| p.as_str())
                .unwrap_or("")
                .to_string(),
        ),
        "mcp_tool_call" => (
            "mcp",
            item.get("tool")
                .and_then(|t| t.as_str())
                .unwrap_or("")
                .to_string(),
        ),
        "web_search" => ("web", String::new()),
        "reasoning" | "agent_message" | "todo_list" => return None,
        _ => (kind, String::new()),
    };
    Some(AgentStreamEvent::ToolActivity {
        tool: tool.to_string(),
        target,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn args_are_read_only() {
        let args = readonly_args(None, true, None);
        assert!(args.contains(&"read-only".to_string()));
        assert!(args.contains(&"--json".to_string()));
        assert_eq!(args[0], "exec");
        let resumed = readonly_args(Some("t-1"), false, None);
        assert_eq!(resumed[0], "exec");
        assert_eq!(resumed[1], "resume");
        assert!(resumed.contains(&"--skip-git-repo-check".to_string()));
    }

    #[test]
    fn model_flag_precedes_resume_subcommand() {
        let args = readonly_args(Some("t-9"), true, Some("gpt-5.4"));
        let m_idx = args.iter().position(|a| a == "-m").expect("-m present");
        assert_eq!(args[m_idx + 1], "gpt-5.4");
        assert!(m_idx < args.iter().position(|a| a == "resume").unwrap());
        // empty model strings are dropped, not passed through
        let no_model = readonly_args(None, true, Some("  "));
        assert!(!no_model.contains(&"-m".to_string()));
    }

    #[test]
    fn parses_thread_and_message() {
        let mut p = CodexJsonlParser::default();
        let out = p.feed(r#"{"type":"thread.started","thread_id":"th-9"}"#);
        assert!(matches!(out.as_slice(), [Parsed::ExternalSid(s)] if s == "th-9"));

        let out = p.feed(
            r#"{"type":"item.completed","item":{"type":"agent_message","text":"答案正文"}}"#,
        );
        assert!(matches!(out.first(), Some(Parsed::Stream(_))));
        assert!(matches!(out.last(), Some(Parsed::Stream(_))));
        assert_eq!(p.final_text.as_deref(), Some("答案正文"));
    }

    #[test]
    fn parses_command_activity_and_turn_end() {
        let mut p = CodexJsonlParser::default();
        let out = p.feed(
            r#"{"type":"item.started","item":{"type":"command_execution","command":"rg foo"}}"#,
        );
        assert!(matches!(
            out.as_slice(),
            [Parsed::Stream(AgentStreamEvent::ToolActivity { tool, .. })] if tool == "shell"
        ));
        let out = p.feed(r#"{"type":"turn.completed","usage":{"input_tokens":1}}"#);
        assert!(matches!(
            out.as_slice(),
            [Parsed::Finished(Outcome::Done { external_sid: None, .. })]
        ));
    }

    #[test]
    fn parses_failure() {
        let mut p = CodexJsonlParser::default();
        let out = p.feed(r#"{"type":"turn.failed","error":{"message":"no auth"}}"#);
        assert!(matches!(
            out.as_slice(),
            [Parsed::Finished(Outcome::Failed { message, .. })] if message == "no auth"
        ));
    }
}
