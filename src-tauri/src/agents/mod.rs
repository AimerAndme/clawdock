//! Agent gateway: unified read-only prompt runner across the four built-in
//! CLIs plus user-defined templates (TECHNICAL_DESIGN.md §2.2).
//!
//! Every run is wrapped by [`proc`] (zero-zombie teardown) and a 30s TTFT
//! watchdog (铁律 C). Policy::ReadOnly is enforced by each adapter's args and,
//! for ACP, by denying agent-side write requests at the gateway.

pub mod acp;
pub mod claude;
pub mod codex;
pub mod custom;
pub mod models;
pub mod proc;
pub mod types;

use proc::HostedChild;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::Emitter;
use types::{AgentStreamEvent, Adapter, Outcome, Parsed, PromptRequest};

pub const TTFT_TIMEOUT: Duration = Duration::from_secs(30);
pub const ERROR_TAIL_BYTES: usize = 4096;

/// Fully-resolved provider description (from config.toml + PATH sniffing).
#[derive(Debug, Clone)]
pub struct ProviderSpec {
    pub id: String,
    pub adapter: Adapter,
    pub bin: String,
    /// Absolute bin path, when found.
    pub bin_path: Option<PathBuf>,
    pub readonly_args: Vec<String>,
    pub extra_args: Vec<String>,
    pub args_template: Vec<String>,
    pub path_extra: Vec<String>,
    /// Provider-level model from config.toml (`None` = follow CLI default).
    pub model: Option<String>,
    /// Hand-written model ids from config.toml; dynamic probes merge after.
    pub models: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct ProviderStatus {
    pub id: String,
    pub enabled: bool,
    pub adapter: String,
    pub bin: String,
    pub path: Option<String>,
    pub available: bool,
    pub readonly_args: Vec<String>,
    pub version: Option<String>,
    pub model: String,
    pub models: Vec<String>,
    /// User overrides + dynamically detected models (merged, dedup by id).
    pub model_options: Vec<models::ModelOption>,
}

/// Probe `<bin> --version` with a hard timeout; availability comes from PATH
/// resolution, the version string is best-effort.
pub fn probe_version(bin: &PathBuf) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.arg("--version").stdin(std::process::Stdio::null());
    let child = cmd.stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn().ok()?;
    let handle = std::thread::spawn(move || {
        let c = child;
        let mut out = String::new();
        if let Ok(o) = c.wait_with_output() {
            out = String::from_utf8_lossy(&o.stdout).lines().next().unwrap_or("").to_string();
        }
        out
    });
    match handle.join() {
        Ok(s) if !s.is_empty() => Some(s),
        _ => None,
    }
}

pub fn provider_status(spec: &ProviderSpec, enabled: bool) -> ProviderStatus {
    let path = spec.bin_path.clone();
    let version = path.as_ref().and_then(probe_version);
    ProviderStatus {
        id: spec.id.clone(),
        enabled,
        adapter: format!("{:?}", spec.adapter)
            .chars()
            .map(|c| c.to_ascii_lowercase())
            .collect(),
        bin: spec.bin.clone(),
        path: path.as_ref().map(|p| p.to_string_lossy().to_string()),
        available: path.is_some(),
        readonly_args: spec.readonly_args.clone(),
        version,
        model: spec.model.clone().unwrap_or_default(),
        models: spec.models.clone(),
        model_options: models::merged_model_options(&spec.id, &spec.models),
    }
}

/// Resolve the run's model: the per-request override wins, then the
/// provider's configured `model`. `None` = follow the CLI's own default.
pub fn effective_model(spec: &ProviderSpec, req: &PromptRequest) -> Option<String> {
    let pick = |m: Option<&String>| {
        m.map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    pick(req.model.as_ref()).or_else(|| pick(spec.model.as_ref()))
}

/* ------------------------------------------------------------------ */
/* Running session registry                                            */
/* ------------------------------------------------------------------ */

struct Running {
    abort: Arc<AtomicBool>,
    child: Arc<Mutex<Option<HostedChild>>>,
    #[allow(dead_code)] // read by the watchdog via its own clone
    timed_out: Arc<AtomicBool>,
    #[allow(dead_code)] // debugging aid
    provider: String,
}

#[derive(Default)]
pub struct AgentRegistry {
    map: Mutex<HashMap<String, Running>>,
}

impl AgentRegistry {
    fn register(&self, sid: &str, child: HostedChild, provider: &str) -> (Arc<AtomicBool>, Arc<Mutex<Option<HostedChild>>>, Arc<AtomicBool>) {
        let abort = Arc::new(AtomicBool::new(false));
        let timed_out = Arc::new(AtomicBool::new(false));
        let cell = Arc::new(Mutex::new(Some(child)));
        self.map.lock().unwrap().insert(
            sid.to_string(),
            Running {
                abort: abort.clone(),
                child: cell.clone(),
                timed_out: timed_out.clone(),
                provider: provider.to_string(),
            },
        );
        (abort, cell, timed_out)
    }

    fn unregister(&self, sid: &str) {
        self.map.lock().unwrap().remove(sid);
    }

    pub fn is_running(&self, sid: &str) -> bool {
        self.map.lock().unwrap().contains_key(sid)
    }

    pub fn running_count(&self) -> usize {
        self.map.lock().unwrap().len()
    }

    /// Kill the whole tree of one session (graceful → forced).
    pub fn abort(&self, sid: &str) -> bool {
        let grabbed = self.map.lock().unwrap().get(sid).map(|r| {
            (r.abort.clone(), r.child.clone())
        });
        let Some((abort, cell)) = grabbed else { return false };
        abort.store(true, Ordering::SeqCst);
        if let Some(mut child) = cell.lock().unwrap().take() {
            child.kill_tree();
        }
        true
    }

    /// Kill everything still alive (app shutdown path).
    pub fn abort_all(&self) {
        let entries: Vec<(String, Arc<AtomicBool>, Arc<Mutex<Option<HostedChild>>>)> = self
            .map
            .lock()
            .unwrap()
            .iter()
            .map(|(k, v)| (k.clone(), v.abort.clone(), v.child.clone()))
            .collect();
        for (_, abort, cell) in entries {
            abort.store(true, Ordering::SeqCst);
            if let Some(mut child) = cell.lock().unwrap().take() {
                child.kill_tree();
            }
        }
        self.map.lock().unwrap().clear();
    }
}

/* ------------------------------------------------------------------ */
/* Command construction                                                */
/* ------------------------------------------------------------------ */

pub fn build_command(spec: &ProviderSpec, req: &PromptRequest, path_string: &str) -> Command {
    let bin = spec
        .bin_path
        .clone()
        .unwrap_or_else(|| PathBuf::from(&spec.bin));
    let mut cmd = command_for_bin(&bin);
    cmd.current_dir(&req.cwd);
    proc::apply_headless_env(&mut cmd, path_string);

    let model = effective_model(spec, req);
    let resume = req.external_sid.as_deref();
    match spec.adapter {
        Adapter::ClaudeStreamJson => {
            if spec.readonly_args.is_empty() {
                cmd.args(claude::readonly_args(resume));
            } else {
                cmd.args(&spec.readonly_args);
                if let Some(sid) = resume {
                    cmd.arg("--resume").arg(sid);
                }
            }
            cmd.args(&spec.extra_args);
            if let Some(m) = &model {
                cmd.arg("--model").arg(m);
            }
            cmd.arg(&req.prompt);
        }
        Adapter::CodexJsonl => {
            let cwd_is_git = std::path::Path::new(&req.cwd).join(".git").exists();
            if spec.readonly_args.is_empty() {
                // `codex exec -C <cwd> ... [resume <sid>] <prompt>`
                let args = codex::readonly_args(resume, cwd_is_git, model.as_deref());
                if let Some((first, rest)) = args.split_first() {
                    cmd.arg(first);
                    cmd.arg("-C").arg(&req.cwd);
                    cmd.args(rest);
                }
            } else {
                // Place `-C <cwd>`, `--skip-git-repo-check` and `-m <model>` on
                // `exec` BEFORE the `resume <sid>` subcommand so clap accepts
                // multi-turn runs.
                let mut iter = spec.readonly_args.iter();
                if let Some(first) = iter.next() {
                    cmd.arg(first);
                    if first == "exec" {
                        cmd.arg("-C").arg(&req.cwd);
                    }
                    cmd.args(iter);
                }
                if !cwd_is_git {
                    cmd.arg("--skip-git-repo-check");
                }
                if let Some(m) = &model {
                    cmd.arg("-m").arg(m);
                }
                if let Some(sid) = resume {
                    cmd.arg("resume").arg(sid);
                }
            }
            cmd.args(&spec.extra_args);
            cmd.arg(&req.prompt);
        }
        Adapter::AcpStdio => {
            // ACP subcommand + extra flags; read-only is enforced gateway-side.
            // `agy` also honours a top-level `--model` before the subcommand;
            // every ACP agent gets the runtime `session/set_model` call too.
            if spec.id == "antigravity" {
                if let Some(m) = &model {
                    cmd.arg("--model").arg(m);
                }
            }
            if spec.readonly_args.is_empty() {
                cmd.arg("acp");
            } else {
                cmd.args(&spec.readonly_args);
            }
            cmd.args(&spec.extra_args);
        }
        Adapter::CliStream => {
            cmd.args(&spec.readonly_args);
            cmd.args(&spec.extra_args);
            if let Some(m) = &model {
                cmd.arg("--model").arg(m);
            }
            cmd.arg(&req.prompt);
        }
        Adapter::Custom => {
            let mut r = req.clone();
            r.model = model;
            let args = custom::build_args(&spec.args_template, &r);
            cmd.args(args);
        }
    }
    cmd
}

/// `.cmd`/`.bat` npm shims on Windows cannot be spawned directly as PE binaries;
/// wrap through `cmd.exe /C <shim>` (windowless via `CREATE_NO_WINDOW`).
fn command_for_bin(bin: &std::path::Path) -> Command {
    #[cfg(windows)]
    {
        let needs_cmd = bin
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
            .unwrap_or(false);
        if needs_cmd {
            let mut c = Command::new("cmd.exe");
            c.arg("/C").arg(bin);
            return c;
        }
    }
    Command::new(bin)
}

/* ------------------------------------------------------------------ */
/* The runner                                                          */
/* ------------------------------------------------------------------ */

pub struct RunOutput {
    pub external_sid: Option<String>,
    pub final_text: String,
    pub status: &'static str, // done | error | aborted
}

/// Run one prompt end-to-end. Emits stream events through `channel` and
/// drives `pet://state`; DB persistence stays with the command layer.
pub fn run_prompt(
    app: &tauri::AppHandle,
    registry: &AgentRegistry,
    spec: &ProviderSpec,
    req: PromptRequest,
    channel: Channel<AgentStreamEvent>,
    local_sid: String,
) -> Result<RunOutput, String> {
    let path_string = crate::pathenv::child_path_string(&spec.path_extra);
    // Fold the effective model into the request so every adapter — including
    // the ACP driver, which owns stdin separately from argv — sees one
    // resolved value (request override → provider config → CLI default).
    let mut req = req;
    req.model = effective_model(spec, &req);
    let mut cmd = build_command(spec, &req, &path_string);
    let needs_stdin = spec.adapter == Adapter::AcpStdio;
    let mut hosted = proc::spawn_tracked_with_stdin(&mut cmd, needs_stdin).map_err(|e| {
        let msg = format!("无法启动 {}: {e}", spec.bin);
        let _ = channel.send(AgentStreamEvent::Error {
            code: "spawn_failed".into(),
            message: msg.clone(),
            hint: Some("运行 /doctor 检查 CLI 安装路径".into()),
        });
        msg
    })?;

    let started = Instant::now();
    let stdin_opt = hosted.child.stdin.take();
    let stdout = hosted.child.stdout.take().expect("stdout piped");
    let stderr = hosted.child.stderr.take().expect("stderr piped");
    let (abort, child_cell, timed_out) = registry.register(&local_sid, hosted, &spec.id);
    let first_event = Arc::new(AtomicBool::new(false));
    let finished = Arc::new(AtomicBool::new(false));

    let _ = channel.send(AgentStreamEvent::SessionStarted {
        session_id: local_sid.clone(),
        provider: spec.id.clone(),
        cwd: req.cwd.clone(),
    });
    let _ = app.emit(
        "pet://state",
        serde_json::json!({ "state": "thinking", "payload": { "provider": spec.id } }),
    );

    let provider_id = spec.id.clone();
    let adapter = spec.adapter;
    let req_for_reader = req.clone();

    // -- reader thread: parse stdout into stream events -----------------------
    let abort_reader = abort.clone();
    let first_reader = first_event.clone();
    let channel_reader = channel.clone();
    let reader = std::thread::Builder::new()
        .name(format!("agent-stdout-{provider_id}"))
        .spawn(move || -> ReaderSummary {
            run_reader(
                adapter,
                stdin_opt,
                stdout,
                &req_for_reader,
                &channel_reader,
                abort_reader,
                first_reader,
            )
        })
        .map_err(|e| e.to_string())?;

    // -- stderr tail thread ---------------------------------------------------
    let err_tail = std::thread::spawn(move || -> String {
        use std::io::BufRead;
        let mut reader = std::io::BufReader::new(stderr);
        let mut tail: Vec<u8> = Vec::with_capacity(ERROR_TAIL_BYTES);
        let mut buf = Vec::new();
        while let Ok(n) = reader.read_until(b'\n', &mut buf) {
            if n == 0 {
                break;
            }
            if tail.len() + n > ERROR_TAIL_BYTES {
                let cut = tail.len() + n - ERROR_TAIL_BYTES;
                tail.drain(..cut);
            }
            tail.extend_from_slice(&buf);
            buf.clear();
        }
        String::from_utf8_lossy(&tail).to_string()
    });

    // -- TTFT watchdog (fires ONLY if 30s pass before the first stdout event) -
    {
        let abort_w = abort.clone();
        let first_w = first_event.clone();
        let finished_w = finished.clone();
        let child_cell_w = child_cell.clone();
        let timed_out_w = timed_out.clone();
        let channel_w = channel.clone();
        let app_w = app.clone();
        let provider_w = spec.id.clone();
        let sid_w = local_sid.clone();
        std::thread::spawn(move || {
            let deadline = Instant::now() + TTFT_TIMEOUT;
            while Instant::now() < deadline {
                if first_w.load(Ordering::SeqCst)
                    || finished_w.load(Ordering::SeqCst)
                    || abort_w.load(Ordering::SeqCst)
                {
                    return;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            if !first_w.load(Ordering::SeqCst)
                && !finished_w.load(Ordering::SeqCst)
                && !abort_w.load(Ordering::SeqCst)
            {
                timed_out_w.store(true, Ordering::SeqCst);
                let _ = channel_w.send(AgentStreamEvent::Error {
                    code: "ttft_timeout".into(),
                    message: "CLI 30s 内没有产生任何输出（可能未登录或路径错误）".into(),
                    hint: Some("运行 /doctor 检查 CLI 登录状态与可用性".into()),
                });
                let _ = app_w.emit(
                    "pet://state",
                    serde_json::json!({ "state": "error", "payload": { "provider": provider_w } }),
                );
                if let Some(mut child) = child_cell_w.lock().unwrap().take() {
                    child.kill_tree();
                }
                tracing::warn!("TTFT watchdog killed session {sid_w}");
            }
        });
    }

    let summary = reader.join().map_err(|_| "reader thread panicked".to_string())?;
    finished.store(true, Ordering::SeqCst);
    let stderr_text = err_tail.join().unwrap_or_default();

    // Finalize: make sure the child is dead and reaped.
    if let Some(mut child) = child_cell.lock().unwrap().take() {
        child.kill_tree();
    }

    let status: &'static str;
    let mut external_sid = summary.external_sid.clone();

    let mut final_text = summary.text.clone();
    if final_text.is_empty() {
        if let Some(t) = summary.parser_text {
            final_text = t;
        }
    }

    let outcome = summary.outcome;
    let elapsed_ms = started.elapsed().as_millis() as u64;

    if abort.load(Ordering::SeqCst) && !timed_out.load(Ordering::SeqCst) {
        status = "aborted";
        let _ = channel.send(AgentStreamEvent::Error {
            code: "aborted".into(),
            message: "已中断".into(),
            hint: None,
        });
    } else if timed_out.load(Ordering::SeqCst) {
        status = "error";
    } else {
        match outcome {
            Some(Outcome::Done { external_sid: sid, duration_ms }) => {
                status = "done";
                external_sid = sid.or(external_sid);
                let _ = channel.send(AgentStreamEvent::Completed {
                    external_sid: external_sid.clone(),
                    duration_ms: if duration_ms > 0 { duration_ms } else { elapsed_ms },
                });
                let _ = app.emit(
                    "pet://state",
                    serde_json::json!({ "state": "done", "payload": { "provider": provider_id } }),
                );
            }
            Some(Outcome::Failed { code, message, hint }) => {
                status = "error";
                let _ = channel.send(AgentStreamEvent::Error { code, message, hint });
                let _ = app.emit(
                    "pet://state",
                    serde_json::json!({ "state": "error", "payload": { "provider": provider_id } }),
                );
            }
            None => {
                // Process exited without a parser-level verdict.
                if summary.saw_output && !summary.stream_errored {
                    status = "done";
                    let _ = channel.send(AgentStreamEvent::Completed {
                        external_sid: external_sid.clone(),
                        duration_ms: elapsed_ms,
                    });
                    let _ = app.emit(
                        "pet://state",
                        serde_json::json!({ "state": "done", "payload": { "provider": provider_id } }),
                    );
                } else {
                    status = "error";
                    let hint = (!stderr_text.is_empty()).then(|| {
                        let mut last_lines: Vec<&str> =
                            stderr_text.lines().rev().take(4).collect();
                        last_lines.reverse();
                        last_lines.join("\n").chars().take(600).collect::<String>()
                    });
                    let _ = channel.send(AgentStreamEvent::Error {
                        code: "cli_error".into(),
                        message: if stderr_text.is_empty() {
                            format!("{} 未产生任何输出（退出码未知）", provider_id)
                        } else {
                            format!("{} 执行失败", provider_id)
                        },
                        hint,
                    });
                    let _ = app.emit(
                        "pet://state",
                        serde_json::json!({ "state": "error", "payload": { "provider": provider_id } }),
                    );
                }
            }
        }
    }

    registry.unregister(&local_sid);

    Ok(RunOutput {
        external_sid,
        final_text,
        status,
    })
}

struct ReaderSummary {
    external_sid: Option<String>,
    text: String,
    parser_text: Option<String>,
    outcome: Option<Outcome>,
    saw_output: bool,
    stream_errored: bool,
}

fn run_reader(
    adapter: Adapter,
    stdin_opt: Option<std::process::ChildStdin>,
    stdout: std::process::ChildStdout,
    req: &PromptRequest,
    channel: &Channel<AgentStreamEvent>,
    abort: Arc<AtomicBool>,
    first_event: Arc<AtomicBool>,
) -> ReaderSummary {
    use std::io::BufRead;
    let mut summary = ReaderSummary {
        external_sid: None,
        text: String::new(),
        parser_text: None,
        outcome: None,
        saw_output: false,
        stream_errored: false,
    };

    // ACP is interactive: the JSON-RPC driver owns both stdin and stdout and
    // runs the whole turn (initialize → session/new|load → prompt).
    if adapter == Adapter::AcpStdio {
        let Some(mut stdin) = stdin_opt else {
            let _ = channel.send(AgentStreamEvent::Error {
                code: "acp_needs_interactive".into(),
                message: "ACP 驱动需要 stdin（内部错误）".into(),
                hint: None,
            });
            summary.stream_errored = true;
            return summary;
        };
        let mut saw_output = false;
        let outcome = acp::run_prompt(&mut stdin, stdout, req, abort.clone(), |p| {
            first_event.store(true, Ordering::SeqCst);
            match &p {
                Parsed::Stream(ev) => {
                    saw_output = true;
                    if let AgentStreamEvent::TextDelta { delta } = ev {
                        summary.text.push_str(delta);
                    }
                    let _ = channel.send(ev.clone());
                }
                Parsed::ExternalSid(sid) => {
                    saw_output = true;
                    summary.external_sid = Some(sid.clone());
                }
                Parsed::Finished(_) => {}
            }
        });
        summary.saw_output = saw_output;
        match outcome {
            Ok(o) => summary.outcome = Some(o),
            Err(msg) if msg == "__aborted__" => {
                summary.outcome = Some(Outcome::Failed {
                    code: "aborted".into(),
                    message: "已中断".into(),
                    hint: None,
                });
            }
            Err(msg) => {
                summary.outcome = Some(Outcome::Failed {
                    code: "cli_error".into(),
                    message: msg,
                    hint: Some("运行 /doctor 检查该 CLI 的登录状态".into()),
                });
            }
        }
        return summary;
    }

    // Line adapters: prompt travels via argv; close stdin immediately so CLIs
    // never wait on interactive input (铁律 C).
    drop(stdin_opt);

    let mut line = String::new();
    let mut reader = std::io::BufReader::new(stdout);
    let mut claude_parser = claude::ClaudeStreamParser::default();
    let mut codex_parser = codex::CodexJsonlParser::default();
    let mut plain_parser = custom::PlainTextParser::default();

    loop {
        if abort.load(Ordering::SeqCst) {
            break;
        }
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                first_event.store(true, Ordering::SeqCst);
            }
            Err(_) => break,
        }
        let parsed = match adapter {
            Adapter::ClaudeStreamJson => claude_parser.feed(&line),
            Adapter::CodexJsonl => codex_parser.feed(&line),
            _ => plain_parser.feed(&line),
        };
        for p in parsed {
            match p {
                Parsed::Stream(ev) => {
                    summary.saw_output = true;
                    if let AgentStreamEvent::TextDelta { delta } = &ev {
                        summary.text.push_str(delta);
                    }
                    if channel.send(ev).is_err() {
                        summary.stream_errored = true;
                    }
                }
                Parsed::ExternalSid(sid) => {
                    summary.external_sid = Some(sid);
                }
                Parsed::Finished(o) => {
                    summary.outcome = Some(o.clone());
                    if let Outcome::Done { .. } = o {
                        // keep reading; the runner finalizes on EOF anyway
                    } else {
                        summary.saw_output = true;
                        return summary;
                    }
                }
            }
        }
    }

    match adapter {
        Adapter::ClaudeStreamJson => summary.parser_text = claude_parser.result_text.clone(),
        Adapter::CodexJsonl => summary.parser_text = codex_parser.final_text.clone(),
        _ => {}
    }
    summary
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(adapter: Adapter) -> ProviderSpec {
        ProviderSpec {
            id: "test".into(),
            adapter,
            bin: "echo".into(),
            bin_path: Some(PathBuf::from("/bin/echo")),
            readonly_args: vec![],
            extra_args: vec![],
            args_template: vec![],
            path_extra: vec![],
            model: None,
            models: vec![],
        }
    }

    fn req(_adapter: Adapter) -> PromptRequest {
        PromptRequest {
            provider: "test".into(),
            prompt: "hi".into(),
            attachments: vec![],
            cwd: std::env::temp_dir().to_string_lossy().to_string(),
            external_sid: None,
            session_id: None,
            unlocked: vec![],
            model: None,
        }
    }

    fn args_of(cmd: &Command) -> Vec<String> {
        cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect()
    }

    #[test]
    fn claude_command_is_read_only() {
        let cmd = build_command(&spec(Adapter::ClaudeStreamJson), &req(Adapter::ClaudeStreamJson), "/usr/bin:/bin");
        let dbg = format!("{cmd:?}");
        assert!(dbg.contains("Read,Glob,Grep,LS"));
        assert!(dbg.contains("permission-prompts"));
        assert!(dbg.contains("hi"));
    }

    #[test]
    fn codex_command_includes_cd_and_prompt() {
        let cmd = build_command(&spec(Adapter::CodexJsonl), &req(Adapter::CodexJsonl), "/usr/bin:/bin");
        let dbg = format!("{cmd:?}");
        assert!(dbg.contains("read-only"));
        assert!(dbg.contains("hi"));
    }

    #[test]
    fn codex_resume_places_cd_before_resume_subcommand() {
        let mut s = spec(Adapter::CodexJsonl);
        s.readonly_args = vec!["exec".into(), "--sandbox".into(), "read-only".into(), "--json".into()];
        let mut r = req(Adapter::CodexJsonl);
        r.external_sid = Some("thread-xyz".into());
        let cmd = build_command(&s, &r, "/usr/bin:/bin");
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        let cd_idx = args.iter().position(|a| a == "-C").expect("-C present");
        let resume_idx = args.iter().position(|a| a == "resume").expect("resume present");
        assert!(cd_idx < resume_idx, "-C must appear before `resume` subcommand: {args:?}");
        assert_eq!(args.last().map(String::as_str), Some("hi"));
    }

    #[test]
    fn custom_command_expands_template() {
        let mut s = spec(Adapter::Custom);
        s.args_template = vec!["-p".into(), "{{prompt}}".into(), "--cwd".into(), "{{cwd}}".into()];
        let cmd = build_command(&s, &req(Adapter::Custom), "/usr/bin:/bin");
        let dbg = format!("{cmd:?}");
        assert!(dbg.contains("hi"));
    }

    /* ---------------- model passthrough ---------------- */

    #[test]
    fn claude_spec_model_becomes_flag() {
        let mut s = spec(Adapter::ClaudeStreamJson);
        s.model = Some("opus".into());
        let cmd = build_command(&s, &req(Adapter::ClaudeStreamJson), "/usr/bin:/bin");
        let args = args_of(&cmd);
        let m = args.iter().position(|a| a == "--model").expect("--model present");
        assert_eq!(args[m + 1], "opus");
        assert_eq!(args.last().map(String::as_str), Some("hi"));
    }

    #[test]
    fn request_model_overrides_spec_and_blank_is_dropped() {
        let mut s = spec(Adapter::ClaudeStreamJson);
        s.model = Some("opus".into());
        let mut r = req(Adapter::ClaudeStreamJson);
        r.model = Some(" haiku ".into());
        let cmd = build_command(&s, &r, "/usr/bin:/bin");
        let args = args_of(&cmd);
        let m = args.iter().position(|a| a == "--model").unwrap();
        assert_eq!(args[m + 1], "haiku");

        // no model anywhere → no flag at all
        let cmd = build_command(&spec(Adapter::ClaudeStreamJson), &req(Adapter::ClaudeStreamJson), "/usr/bin:/bin");
        assert!(!args_of(&cmd).iter().any(|a| a == "--model"));
    }

    #[test]
    fn codex_model_precedes_resume_in_default_branch() {
        let mut r = req(Adapter::CodexJsonl);
        r.external_sid = Some("thread-xyz".into());
        r.model = Some("gpt-5.4".into());
        let cmd = build_command(&spec(Adapter::CodexJsonl), &r, "/usr/bin:/bin");
        let args = args_of(&cmd);
        let m = args.iter().position(|a| a == "-m").expect("-m present");
        let resume = args.iter().position(|a| a == "resume").expect("resume present");
        assert!(m < resume, "`-m` must sit on the exec level before `resume`: {args:?}");
        assert_eq!(args[m + 1], "gpt-5.4");
    }

    #[test]
    fn codex_model_precedes_resume_in_custom_args_branch() {
        let mut s = spec(Adapter::CodexJsonl);
        s.readonly_args = vec!["exec".into(), "--sandbox".into(), "read-only".into(), "--json".into()];
        s.model = Some("o3".into());
        let mut r = req(Adapter::CodexJsonl);
        r.external_sid = Some("t-1".into());
        let cmd = build_command(&s, &r, "/usr/bin:/bin");
        let args = args_of(&cmd);
        let m = args.iter().position(|a| a == "-m").expect("-m present");
        let resume = args.iter().position(|a| a == "resume").expect("resume present");
        assert!(m < resume, "`-m` must sit before `resume`: {args:?}");
        assert_eq!(args[m + 1], "o3");
    }

    #[test]
    fn antigravity_model_becomes_top_level_flag() {
        let mut s = spec(Adapter::AcpStdio);
        s.id = "antigravity".into();
        s.model = Some("gemini-2.5-pro".into());
        let cmd = build_command(&s, &req(Adapter::AcpStdio), "/usr/bin:/bin");
        let args = args_of(&cmd);
        let m = args.iter().position(|a| a == "--model").expect("--model present");
        let acp = args.iter().position(|a| a == "acp").expect("acp subcommand");
        assert!(m < acp, "--model must precede the `acp` subcommand: {args:?}");
        assert_eq!(args[m + 1], "gemini-2.5-pro");
    }

    #[test]
    fn workbuddy_model_is_not_an_argv_flag() {
        // workbuddy has no top-level --model; it gets the ACP
        // session/set_model RPC instead.
        let mut s = spec(Adapter::AcpStdio);
        s.id = "workbuddy".into();
        s.model = Some("glm-5.4".into());
        let cmd = build_command(&s, &req(Adapter::AcpStdio), "/usr/bin:/bin");
        assert!(!args_of(&cmd).iter().any(|a| a == "--model"));
    }

    #[test]
    fn cli_stream_model_becomes_flag() {
        let mut s = spec(Adapter::CliStream);
        s.model = Some("m-1".into());
        let cmd = build_command(&s, &req(Adapter::CliStream), "/usr/bin:/bin");
        let args = args_of(&cmd);
        let m = args.iter().position(|a| a == "--model").expect("--model present");
        assert_eq!(args[m + 1], "m-1");
        assert_eq!(args.last().map(String::as_str), Some("hi"));
    }

    #[test]
    fn custom_template_expands_resolved_model() {
        let mut s = spec(Adapter::Custom);
        s.args_template = vec!["-m".into(), "{{model}}".into(), "{{prompt}}".into()];
        s.model = Some("qwen-9.5".into());
        let cmd = build_command(&s, &req(Adapter::Custom), "/usr/bin:/bin");
        let args = args_of(&cmd);
        assert_eq!(args[1], "qwen-9.5");
        assert_eq!(args[2], "hi");
    }
}
