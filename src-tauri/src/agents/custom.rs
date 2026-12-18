//! `custom` driver — user-defined CLI templates from `config.toml`
//! (`{{prompt}}`, `{{files}}`, `{{cwd}}` placeholders), streamed as plain text.

use super::types::{PromptRequest, Parsed};

/// Substitute the template placeholders. Returns the final argv.
pub fn build_args(template: &[String], req: &PromptRequest) -> Vec<String> {
    let files = req
        .attachments
        .iter()
        .map(|a| a.path.clone())
        .collect::<Vec<_>>()
        .join(" ");
    let model = req.model.as_deref().unwrap_or("");
    template
        .iter()
        .map(|arg| {
            arg.replace("{{prompt}}", &req.prompt)
                .replace("{{files}}", &files)
                .replace("{{cwd}}", &req.cwd)
                .replace("{{model}}", model)
        })
        .collect()
}

/// Plain-text stdout adapter: each non-empty line becomes a typed delta.
/// Empty lines are preserved as single newlines to keep paragraph breaks.
#[derive(Default)]
pub struct PlainTextParser {
    first_line_seen: bool,
}

impl PlainTextParser {
    pub fn feed(&mut self, line: &str) -> Vec<Parsed> {
        let line = line.trim_end_matches(['\r']);
        if line.is_empty() {
            if self.first_line_seen {
                return vec![Parsed::text("\n")];
            }
            return vec![];
        }
        self.first_line_seen = true;
        vec![Parsed::text(&format!("{line}\n"))]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(prompt: &str) -> PromptRequest {
        PromptRequest {
            provider: "custom".into(),
            prompt: prompt.into(),
            attachments: vec![],
            cwd: "/tmp".into(),
            external_sid: None,
            session_id: None,
            unlocked: vec![],
            model: None,
        }
    }

    #[test]
    fn template_substitution() {
        let args = build_args(
            &["-p".into(), "{{prompt}}".into(), "--ctx".into(), "{{files}}".into(), "--cwd".into(), "{{cwd}}".into()],
            &req("explain this"),
        );
        assert_eq!(args[1], "explain this");
        assert_eq!(args[3], ""); // {{files}} with no attachments
        assert_eq!(args[5], "/tmp");
    }

    #[test]
    fn template_files_placeholder() {
        let mut r = req("go");
        r.attachments = vec![
            crate::guard::classify(std::path::Path::new("/a/x.ts")),
            crate::guard::classify(std::path::Path::new("/b/y.py")),
        ];
        let args = build_args(&["{{files}}".into()], &r);
        assert_eq!(args[0], "/a/x.ts /b/y.py");
    }

    #[test]
    fn template_model_placeholder() {
        let mut r = req("go");
        r.model = Some("glm-5.4".into());
        let args = build_args(&["-m".into(), "{{model}}".into()], &r);
        assert_eq!(args[1], "glm-5.4");
        // unset model expands to an empty string, matching {{files}} semantics
        let args = build_args(&["{{model}}".into()], &req("go"));
        assert_eq!(args[0], "");
    }

    #[test]
    fn plain_text_streams_lines() {
        let mut p = PlainTextParser::default();
        assert!(p.feed("").is_empty()); // leading blank ignored
        assert_eq!(delta(p.feed("hello")), "hello\n");
        assert_eq!(delta(p.feed("")), "\n");
        assert_eq!(delta(p.feed("world")), "world\n");
    }

    fn delta(out: Vec<Parsed>) -> String {
        match &out[..] {
            [Parsed::Stream(super::super::types::AgentStreamEvent::TextDelta { delta })] => delta.clone(),
            other => panic!("unexpected {other:?}"),
        }
    }
}
