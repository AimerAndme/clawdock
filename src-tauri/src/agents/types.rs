//! Shared types for the Agent gateway: stream contract, requests, outcomes.

use crate::guard::AttachmentInfo;
use serde::{Deserialize, Serialize};

/// High-frequency stream contract (TECHNICAL_DESIGN.md §6.5). Delivered over a
/// dedicated `tauri::ipc::Channel`, never the global event bus.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", rename_all_fields = "snake_case")]
pub enum AgentStreamEvent {
    SessionStarted {
        session_id: String,
        provider: String,
        cwd: String,
    },
    TextDelta {
        delta: String,
    },
    ToolActivity {
        tool: String,
        target: String,
    },
    Completed {
        external_sid: Option<String>,
        duration_ms: u64,
    },
    Error {
        code: String,
        message: String,
        hint: Option<String>,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct PromptRequest {
    pub provider: String,
    pub prompt: String,
    /// Already-filtered context (sensitive files removed unless unlocked).
    #[serde(default)]
    pub attachments: Vec<AttachmentInfo>,
    pub cwd: String,
    #[serde(default)]
    pub external_sid: Option<String>,
    /// Local DB session id — present when continuing an existing conversation.
    #[serde(default)]
    pub session_id: Option<String>,
    /// Sensitive paths the user explicitly unlocked in the HUD.
    #[serde(default)]
    pub unlocked: Vec<String>,
    /// Model override for this run; `None`/empty falls back to the
    /// provider's configured `model` (config.toml), then the CLI default.
    #[serde(default)]
    pub model: Option<String>,
}

/// Terminal outcome reported by an adapter's parser.
#[derive(Debug, Clone)]
pub enum Outcome {
    /// Success; optional native session id for `--resume`, duration in ms.
    Done { external_sid: Option<String>, duration_ms: u64 },
    Failed { code: String, message: String, hint: Option<String> },
}

/// What a line parser produces.
#[derive(Debug, Clone)]
pub enum Parsed {
    /// Forward to the HUD channel.
    Stream(AgentStreamEvent),
    /// The CLI's native session id (for `--resume` / ACP `session/load`).
    ExternalSid(String),
    /// Terminal state; the runner stops feeding lines after this.
    Finished(Outcome),
}

impl Parsed {
    pub fn text(delta: &str) -> Self {
        Parsed::Stream(AgentStreamEvent::TextDelta { delta: delta.to_string() })
    }
}

/// Adapter-specific arg/strategy descriptor (read-only policy is applied here).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Adapter {
    ClaudeStreamJson,
    CodexJsonl,
    AcpStdio,
    CliStream,
    Custom,
}

impl Adapter {
    pub fn parse(s: &str) -> Adapter {
        match s {
            "claude-stream-json" => Adapter::ClaudeStreamJson,
            "codex-jsonl" => Adapter::CodexJsonl,
            "acp-stdio" => Adapter::AcpStdio,
            "cli-stream" => Adapter::CliStream,
            _ => Adapter::Custom,
        }
    }
}

/// Chunk a long text into typed-out deltas so single-shot CLIs still feel
/// streamed (no artificial sleeps — the HUD renders as fast as events arrive).
pub fn chunk_text(text: &str, chunk: usize) -> Vec<Parsed> {
    if text.is_empty() {
        return vec![];
    }
    let mut out = Vec::new();
    let mut buf = String::new();
    let mut count = 0;
    for word in text.split_inclusive(' ') {
        buf.push_str(word);
        count += word.len();
        if count >= chunk {
            out.push(Parsed::text(&buf));
            buf.clear();
            count = 0;
        }
    }
    if !buf.is_empty() {
        out.push(Parsed::text(&buf));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_serialization_matches_frontend_contract() {
        let ev = AgentStreamEvent::ToolActivity {
            tool: "Read".into(),
            target: "src/main.rs".into(),
        };
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["type"], "tool_activity");
        assert_eq!(json["tool"], "Read");
        assert_eq!(json["target"], "src/main.rs");

        let ev = AgentStreamEvent::Completed { external_sid: None, duration_ms: 42 };
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["type"], "completed");
        assert_eq!(json["external_sid"], serde_json::Value::Null);
        assert_eq!(json["duration_ms"], 42);

        let ev = AgentStreamEvent::Error {
            code: "ttft_timeout".into(),
            message: "no output".into(),
            hint: Some("run /doctor".into()),
        };
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["code"], "ttft_timeout");
        assert_eq!(json["hint"], "run /doctor");
    }

    #[test]
    fn chunk_text_breaks_long_strings() {
        let text = "word ".repeat(100);
        let chunks = chunk_text(&text, 80);
        assert!(chunks.len() >= 3);
        let joined: String = chunks
            .into_iter()
            .map(|c| match c {
                Parsed::Stream(AgentStreamEvent::TextDelta { delta }) => delta,
                _ => unreachable!(),
            })
            .collect();
        assert_eq!(joined, text);
    }
}
