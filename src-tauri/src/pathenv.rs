//! Login-shell `PATH` recovery (TECHNICAL_DESIGN.md §6.2, 铁律 A).
//!
//! When launched from Finder / login items a macOS GUI app gets
//! `/usr/bin:/bin` only. We sniff the user's real login PATH once via
//! `$SHELL -ilc "env"` (1.5s timeout, non-fatal), union it with well-known
//! fallback directories and keep the result for every child process spawn.

use std::collections::HashSet;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::Duration;

const SNIFF_TIMEOUT_MS: u64 = 1500;

/// Well-known tool directories appended when the sniff misses them.
fn fallback_dirs() -> Vec<PathBuf> {
    let home = std::env::var("HOME").unwrap_or_default();
    let mut v = vec![
        "/opt/homebrew/bin".to_string(),
        "/usr/local/bin".to_string(),
        format!("{home}/.cargo/bin"),
        format!("{home}/.local/bin"),
        format!("{home}/bin"),
        format!("{home}/.npm-global/bin"),
        format!("{home}/node_modules/.bin"),
        "/usr/local/sbin".to_string(),
    ];
    if let Ok(nvm) = std::env::var("NVM_BIN") {
        if !nvm.is_empty() {
            v.push(nvm);
        }
    }
    v.into_iter().map(PathBuf::from).collect()
}

fn split_path(raw: &str) -> Vec<PathBuf> {
    raw.split(std::path::MAIN_SEPARATOR)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .collect()
}

/// Run `$SHELL -ilc "env"` and extract `PATH=...`. Returns `None` on timeout
/// or failure — sniffing is best-effort by design.
fn sniff_login_path() -> Option<Vec<PathBuf>> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let output = Command::new(&shell)
        .arg("-ilc")
        .arg("env")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("TERM", "dumb")
        .env("CI", "1")
        .output();
    match output {
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                if let Some(rest) = line.strip_prefix("PATH=") {
                    return Some(split_path(rest));
                }
            }
            None
        }
        _ => None,
    }
}

/// Blocks at most ~1.6s on first call; later calls reuse the cached result.
pub fn sniffed_path() -> Vec<PathBuf> {
    static CACHE: OnceLock<Vec<PathBuf>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            let mut dirs: Vec<PathBuf> = Vec::new();
            let mut seen: HashSet<PathBuf> = HashSet::new();
            let mut push = |d: PathBuf| {
                if d.is_absolute() && seen.insert(d.clone()) {
                    dirs.push(d);
                }
            };

            // 1) the PATH we were launched with (covers dev-terminal launches)
            if let Ok(p) = std::env::var("PATH") {
                for d in split_path(&p) {
                    push(d);
                }
            }
            // 2) login-shell sniff (GUI launches)
            if let Some(sniffed) = sniff_with_timeout() {
                for d in sniffed {
                    push(d);
                }
            }
            // 3) well-known fallbacks
            for d in fallback_dirs() {
                push(d);
            }
            dirs
        })
        .clone()
}

fn sniff_with_timeout() -> Option<Vec<PathBuf>> {
    // Command::output has no timeout; run on a thread and race a sleep.
    let handle = std::thread::spawn(sniff_login_path);
    let deadline = Duration::from_millis(SNIFF_TIMEOUT_MS);
    let start = std::time::Instant::now();
    loop {
        if handle.is_finished() {
            return handle.join().ok().flatten();
        }
        if start.elapsed() > deadline {
            return None;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// The merged `PATH` string used for every child process.
pub fn child_path_string(extra: &[String]) -> String {
    let mut dirs = sniffed_path();
    for e in extra {
        let p = PathBuf::from(e);
        if p.is_absolute() && !dirs.contains(&p) {
            dirs.insert(0, p);
        }
    }
    dirs.iter()
        .map(|d| d.to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join(std::path::MAIN_SEPARATOR_STR)
}

/// Resolve a binary name to an absolute path using the sniffed PATH.
pub fn resolve_bin(name: &str, extra: &[String]) -> Option<PathBuf> {
    if name.contains(std::path::MAIN_SEPARATOR) {
        let p = PathBuf::from(name);
        return p.exists().then_some(p);
    }
    for dir in sniffed_path().into_iter().rev() {
        let cand = dir.join(name);
        if cand.is_file() {
            return Some(cand);
        }
    }
    // config-provided extra entries (prepended, so checked last here)
    for e in extra.iter().rev() {
        let cand = PathBuf::from(e).join(name);
        if cand.is_file() {
            return Some(cand);
        }
    }
    which::which(name).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffed_path_contains_fallbacks() {
        let dirs = sniffed_path();
        // the well-known fallback dirs must always be appended
        assert!(
            dirs.iter().any(|d| d == &PathBuf::from("/opt/homebrew/bin"))
                || dirs.iter().any(|d| d == &PathBuf::from("/usr/local/bin")),
            "homebrew fallbacks missing: {dirs:?}"
        );
        assert!(dirs.iter().all(|d| d.is_absolute()));
        // no duplicates
        let mut sorted = dirs.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), dirs.len());
    }

    #[test]
    fn resolve_bin_finds_system_tool() {
        // /usr/bin/env exists on macOS and Linux CI runners
        let found = resolve_bin("env", &[]);
        assert!(found.is_some());
    }

    #[test]
    fn resolve_bin_rejects_missing() {
        assert!(resolve_bin("definitely-not-a-real-bin-3f9a", &[]).is_none());
    }
}
