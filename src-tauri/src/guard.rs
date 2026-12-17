//! File-drag guardrails (TECHNICAL_DESIGN.md §6.4 — Context Harvester Guardrails).
//!
//! - sensitive credential files are flagged (locked until explicitly unlocked);
//! - junk directories and oversized/binary files pass only a path + head summary;
//! - the CLI working directory is derived from the nearest common git root.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const MAX_INLINE_BYTES: u64 = 5 * 1024 * 1024;
pub const SUMMARY_MAX_LINES: usize = 12;
pub const SUMMARY_MAX_BYTES: usize = 2048;

const IGNORED_DIR_NAMES: &[&str] = &[".git", "node_modules", "target", "dist", "build", "__pycache__", ".venv"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentKind {
    Text,
    Binary,
    Image,
    Large,
    Dir,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct AttachmentInfo {
    pub path: String,
    pub display: String,
    pub kind: AttachmentKind,
    pub is_dir: bool,
    pub size: u64,
    pub lines: Option<u64>,
    pub summary: Option<String>,
    pub sensitive: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CwdKind {
    Git,
    Parent,
    Common,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct FeedContext {
    pub attachments: Vec<AttachmentInfo>,
    pub cwd: String,
    pub cwd_kind: CwdKind,
    pub git_root: Option<String>,
    pub warning: Option<String>,
    pub petpack: Option<PetPackHit>,
}

/// Dropped item that looks like a skin pack rather than context to feed.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetPackHit {
    pub path: String,
    pub is_zip: bool,
}

/// Detect credential-looking files by name. Deliberately conservative:
/// `.pem/.key` without certificate names still count — better safe than burned.
pub fn detect_sensitive(path: &Path) -> Option<&'static str> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let lower = name.as_str();
    if lower.starts_with(".env") || lower.contains(".env.") {
        return Some(".env 凭证文件");
    }
    for ext in [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".kdbx", ".sqlite", ".sqlite3", ".db-shm", ".db-wal"] {
        if lower.ends_with(ext) {
            return Some(ext);
        }
    }
    if lower.starts_with("id_rsa") || lower.starts_with("id_ed25519") || lower.starts_with("id_ecdsa") || lower.starts_with("id_dsa") {
        return Some("SSH 私钥");
    }
    if lower.contains("credential") || lower.contains("secret") || lower.contains(".netrc") || lower == ".npmrc" || lower == ".aws" {
        return Some("凭证文件");
    }
    if lower == "authorized_keys" || lower == "known_hosts" {
        return Some("SSH 相关文件");
    }
    None
}

fn looks_binary(bytes: &[u8]) -> bool {
    if bytes.iter().take(4096).any(|b| *b == 0) {
        return true;
    }
    // high proportion of control chars (excluding \t \n \r \f \b \esc)
    let sample = &bytes[..bytes.len().min(4096)];
    let ctrl = sample
        .iter()
        .filter(|b| **b < 9 || (**b > 13 && **b < 27) || (**b > 27 && **b < 32))
        .count();
    sample.len() > 0 && ctrl * 20 > sample.len()
}

fn image_ext(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).map(|s| s.to_lowercase()).as_deref(),
        Some("png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg")
    )
}

fn text_ext(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).map(|s| s.to_lowercase()).as_deref(),
        Some(
            "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "go" | "java" | "kt" | "c" | "h" | "cpp"
                | "hpp" | "m" | "mm" | "swift" | "rb" | "php" | "cs" | "sh" | "zsh" | "bash"
                | "fish" | "toml" | "yaml" | "yml" | "json" | "jsonc" | "md" | "markdown"
                | "txt" | "log" | "xml" | "html" | "css" | "scss" | "less" | "sql" | "csv"
                | "ini" | "conf" | "cfg" | "props" | "gradle" | "lock" | "env" | "gitignore"
                | "dockerfile" | "makefile" | "vue" | "svelte" | "astro" | "graphql" | "proto"
        )
    )
}

/// Read a head summary for reference-only files.
pub fn head_summary(path: &Path, max_lines: usize, max_bytes: usize) -> Option<String> {
    let data = std::fs::read(path).ok()?;
    let mut out = String::new();
    let mut bytes = 0usize;
    for line in String::from_utf8_lossy(&data).lines().take(max_lines) {
        if bytes + line.len() > max_bytes {
            out.push_str("…\n");
            break;
        }
        out.push_str(line);
        out.push('\n');
        bytes += line.len();
    }
    Some(out.trim_end().to_string())
}

fn count_lines(path: &Path) -> Option<u64> {
    let data = std::fs::read(path).ok()?;
    Some(String::from_utf8_lossy(&data).lines().count() as u64)
}

/// Classify one dropped path. Directories are marked `Dir`; the caller decides
/// whether to expand them (bounded by `expand_dir`).
pub fn classify(path: &Path) -> AttachmentInfo {
    let display = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string());
    let sensitive = detect_sensitive(path);
    let meta = std::fs::metadata(path).ok();
    let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);

    let (kind, lines, summary) = if is_dir {
        (AttachmentKind::Dir, None, None)
    } else if image_ext(path) {
        (AttachmentKind::Image, None, None)
    } else if size > MAX_INLINE_BYTES {
        (AttachmentKind::Large, None, head_summary(path, 6, 600))
    } else {
        let head = std::fs::File::open(path)
            .and_then(|mut f| {
                use std::io::Read;
                let mut buf = vec![0u8; 4096];
                let n = f.read(&mut buf)?;
                buf.truncate(n);
                Ok(buf)
            })
            .unwrap_or_default();
        if !text_ext(path) && looks_binary(&head) {
            (AttachmentKind::Binary, None, head_summary(path, 4, 400))
        } else {
            (AttachmentKind::Text, count_lines(path), None)
        }
    };

    AttachmentInfo {
        path: path.to_string_lossy().to_string(),
        display,
        kind,
        is_dir,
        size,
        lines,
        summary,
        sensitive: sensitive.is_some(),
        reason: sensitive.map(|s| s.to_string()),
    }
}

/// Expand a directory into (bounded) child files, skipping junk directories.
pub fn expand_dir(path: &Path, max_entries: usize) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if out.len() >= max_entries {
            break;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let p = entry.path();
            let name = p
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if IGNORED_DIR_NAMES.contains(&name.as_str()) {
                continue;
            }
            if p.is_dir() {
                stack.push(p);
            } else if out.len() < max_entries {
                out.push(p);
            }
        }
    }
    out
}

/// Nearest enclosing git repository root (directory containing `.git`).
pub fn git_root(from: &Path) -> Option<PathBuf> {
    let mut cur = Some(from);
    while let Some(dir) = cur {
        if dir.join(".git").exists() {
            return Some(dir.to_path_buf());
        }
        cur = dir.parent();
    }
    None
}

fn common_ancestors(paths: &[PathBuf]) -> Option<PathBuf> {
    let first = paths.first()?.parent()?.to_path_buf();
    let mut common = first;
    loop {
        if paths.iter().all(|p| p.starts_with(&common)) {
            return Some(common);
        }
        common = common.parent()?.to_path_buf();
    }
}

/// cwd derivation per TECHNICAL_DESIGN.md §6.4 rule 3.
pub fn derive_cwd(paths: &[PathBuf]) -> (PathBuf, CwdKind, Option<PathBuf>, Option<String>) {
    if paths.is_empty() {
        return (std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")), CwdKind::Common, None, None);
    }
    let roots: Vec<Option<PathBuf>> = paths.iter().map(|p| git_root(p)).collect();
    if roots.iter().all(|r| r.is_some()) && roots.iter().all(|r| *r == roots[0]) {
        let root = roots[0].clone().unwrap();
        return (root.clone(), CwdKind::Git, Some(root), None);
    }
    if roots.iter().any(|r| r.is_some()) {
        // mixed git / non-git: still prefer the common ancestor
        let anc = common_ancestors(paths).unwrap_or_else(|| paths[0].parent().unwrap().to_path_buf());
        let warning = if roots.iter().filter(|r| r.is_some()).count() == 1 {
            "跨仓库投喂：已取最近公共父目录作为 cwd".to_string()
        } else {
            "多个不同仓库：已取最近公共父目录作为 cwd".to_string()
        };
        return (anc, CwdKind::Common, None, Some(warning));
    }
    if paths.len() == 1 {
        let parent = paths[0].parent().map(|p| p.to_path_buf()).unwrap_or_else(|| paths[0].clone());
        return (parent, CwdKind::Parent, None, None);
    }
    let anc = common_ancestors(paths).unwrap_or_else(|| paths[0].parent().unwrap().to_path_buf());
    (anc, CwdKind::Common, None, None)
}

/// Build the full feed context for a drop event.
pub fn build_feed_context(paths: &[String]) -> FeedContext {
    let mut petpack = None;
    let mut attachments = Vec::new();
    let mut plain: Vec<PathBuf> = Vec::new();

    for raw in paths {
        let p = PathBuf::from(raw);
        if is_petpack(&p) {
            petpack = Some(PetPackHit {
                path: p.to_string_lossy().to_string(),
                is_zip: p
                    .extension()
                    .map(|e| e.to_string_lossy().to_lowercase() == "petpack")
                    .unwrap_or(false),
            });
            continue;
        }
        let meta = std::fs::metadata(&p);
        if meta.as_ref().map(|m| m.is_dir()).unwrap_or(false) {
            // feed the directory as a reference + top-level children
            attachments.push(classify(&p));
            plain.push(p.clone());
            for child in expand_dir(&p, 12) {
                attachments.push(classify(&child));
                plain.push(child);
            }
        } else {
            attachments.push(classify(&p));
            plain.push(p);
        }
    }

    let (cwd, cwd_kind, git_root, warning) = derive_cwd(&plain);
    FeedContext {
        attachments,
        cwd: cwd.to_string_lossy().to_string(),
        cwd_kind,
        git_root: git_root.map(|g| g.to_string_lossy().to_string()),
        warning,
        petpack,
    }
}

pub fn is_petpack(path: &Path) -> bool {
    if path.is_file()
        && path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase() == "petpack")
            .unwrap_or(false)
    {
        return true;
    }
    path.is_dir() && path.join("manifest.json").is_file()
}

/// Files that will actually be passed as context (sensitive ones only when
/// explicitly unlocked).
pub fn context_for_cli(attachments: &[AttachmentInfo], unlocked_paths: &[String]) -> Vec<AttachmentInfo> {
    attachments
        .iter()
        .filter(|a| !a.sensitive || unlocked_paths.iter().any(|u| u == &a.path))
        .cloned()
        .collect()
}

/// Render the attachment manifest appended to prompts (paths + metadata only).
pub fn render_manifest(attachments: &[AttachmentInfo]) -> String {
    if attachments.is_empty() {
        return String::new();
    }
    let mut out = String::from("\n\n[Attached context — read-only]\n");
    for a in attachments {
        let meta = match a.kind {
            AttachmentKind::Dir => format!("directory"),
            AttachmentKind::Image => format!("image, {} B", a.size),
            AttachmentKind::Binary => format!("binary, {} B", a.size),
            AttachmentKind::Large => format!("large file, {} B", a.size),
            AttachmentKind::Text => format!(
                "text file{}",
                a.lines.map(|l| format!(", {l} lines")).unwrap_or_default()
            ),
        };
        out.push_str(&format!("- {} ({})\n", a.path, meta));
        if let Some(s) = &a.summary {
            out.push_str(&format!("  head: {}\n", s.replace('\n', " | ")));
        }
    }
    out.push_str("Use your read tools to inspect these paths as needed.\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpfile(dir: &tempfile::TempDir, name: &str, content: &[u8]) -> PathBuf {
        let p = dir.path().join(name);
        std::fs::write(&p, content).unwrap();
        p
    }

    #[test]
    fn sensitive_detection() {
        assert!(detect_sensitive(Path::new("/x/.env.local")).is_some());
        assert!(detect_sensitive(Path::new("/x/.env")).is_some());
        assert!(detect_sensitive(Path::new("/x/server.pem")).is_some());
        assert!(detect_sensitive(Path::new("/x/my.key")).is_some());
        assert!(detect_sensitive(Path::new("/x/id_rsa")).is_some());
        assert!(detect_sensitive(Path::new("/x/id_ed25519.pub")).is_some());
        assert!(detect_sensitive(Path::new("/x/credentials.json")).is_some());
        assert!(detect_sensitive(Path::new("/x/SECRETS.txt")).is_some());
        assert!(detect_sensitive(Path::new("/x/data.sqlite3")).is_some());
        assert!(detect_sensitive(Path::new("/x/auth.ts")).is_none());
        assert!(detect_sensitive(Path::new("/x/keyboard.keymap")).is_none()); // .keymap != .key
    }

    #[test]
    fn classification_kinds() {
        let dir = tempfile::tempdir().unwrap();
        let text = tmpfile(&dir, "main.rs", b"fn main() {}\nlet x = 1;\n");
        let a = classify(&text);
        assert_eq!(a.kind, AttachmentKind::Text);
        assert_eq!(a.lines, Some(2));
        assert!(!a.sensitive);

        let bin = tmpfile(&dir, "blob.bin", &[0u8, 1, 0, 2, 0, 3, 255, 0, 0, 0]);
        let b = classify(&bin);
        assert_eq!(b.kind, AttachmentKind::Binary);

        let img = tmpfile(&dir, "shot.png", b"\x89PNG");
        assert_eq!(classify(&img).kind, AttachmentKind::Image);
    }

    #[test]
    fn large_file_passes_reference_only() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("huge.log");
        std::fs::write(&p, vec![b'x'; MAX_INLINE_BYTES as usize + 1]).unwrap();
        let a = classify(&p);
        assert_eq!(a.kind, AttachmentKind::Large);
        assert!(a.summary.is_some());
    }

    #[test]
    fn sensitive_never_reaches_cli_without_unlock() {
        let dir = tempfile::tempdir().unwrap();
        let envf = tmpfile(&dir, ".env.production", b"TOKEN=abc\n");
        let code = tmpfile(&dir, "app.ts", b"export const x = 1;\n");
        let ctx = build_feed_context(&[envf.to_string_lossy().into(), code.to_string_lossy().into()]);
        assert_eq!(ctx.attachments.len(), 2);
        let env_info = ctx.attachments.iter().find(|a| a.sensitive).unwrap();
        assert!(env_info.reason.is_some());
        let passed = context_for_cli(&ctx.attachments, &[]);
        assert_eq!(passed.len(), 1);
        assert_eq!(passed[0].path, code.to_string_lossy());
        let passed_unlocked = context_for_cli(&ctx.attachments, &[envf.to_string_lossy().to_string()]);
        assert_eq!(passed_unlocked.len(), 2);
    }

    #[test]
    fn cwd_from_single_git_file() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(repo.join("src/deep")).unwrap();
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        let f = repo.join("src/deep/auth.ts");
        std::fs::write(&f, b"export {};").unwrap();
        let (cwd, kind, root, _) = derive_cwd(&[f]);
        assert_eq!(kind, CwdKind::Git);
        assert_eq!(cwd, repo);
        assert_eq!(root, Some(repo));
    }

    #[test]
    fn cwd_same_repo_multi_file() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(repo.join("a")).unwrap();
        std::fs::create_dir_all(repo.join("b")).unwrap();
        let fa = repo.join("a/x.ts");
        let fb = repo.join("b/y.ts");
        std::fs::write(&fa, b"").unwrap();
        std::fs::write(&fb, b"").unwrap();
        let (cwd, kind, root, warn) = derive_cwd(&[fa, fb]);
        assert_eq!(kind, CwdKind::Git);
        assert_eq!(cwd, repo);
        assert_eq!(root, Some(repo));
        assert!(warn.is_none());
    }

    #[test]
    fn cwd_cross_repo_falls_back_to_common_parent() {
        let dir = tempfile::tempdir().unwrap();
        let r1 = dir.path().join("r1");
        let r2 = dir.path().join("r2");
        std::fs::create_dir_all(r1.join(".git")).unwrap();
        std::fs::create_dir_all(r2.join(".git")).unwrap();
        let fa = r1.join("a.ts");
        let fb = r2.join("b.ts");
        std::fs::write(&fa, b"").unwrap();
        std::fs::write(&fb, b"").unwrap();
        let (cwd, kind, root, warn) = derive_cwd(&[fa, fb]);
        assert_eq!(kind, CwdKind::Common);
        assert_eq!(cwd, dir.path());
        assert!(root.is_none());
        assert!(warn.is_some());
    }

    #[test]
    fn cwd_non_git_single_file_uses_parent() {
        let dir = tempfile::tempdir().unwrap();
        let f = tmpfile(&dir, "loose.txt", b"hi");
        let (cwd, kind, root, _) = derive_cwd(&[f]);
        assert_eq!(kind, CwdKind::Parent);
        assert_eq!(cwd, dir.path());
        assert!(root.is_none());
    }

    #[test]
    fn expand_dir_skips_junk() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("proj");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/left-pad")).unwrap();
        std::fs::create_dir_all(root.join(".git/objects")).unwrap();
        std::fs::write(root.join("src/a.ts"), b"").unwrap();
        std::fs::write(root.join("node_modules/left-pad/index.js"), b"").unwrap();
        std::fs::write(root.join(".git/config"), b"").unwrap();
        let found = expand_dir(&root, 100);
        assert_eq!(found.len(), 1);
        assert!(found[0].ends_with("src/a.ts"));
    }

    #[test]
    fn manifest_rendering_is_reference_style() {
        let dir = tempfile::tempdir().unwrap();
        let code = tmpfile(&dir, "app.ts", b"const a = 1;\nconst b = 2;\n");
        let info = classify(&code);
        let m = render_manifest(&[info]);
        assert!(m.contains("app.ts"));
        assert!(m.contains("text file, 2 lines"));
        assert!(m.contains("read tools"));
        assert!(!m.contains("const a = 1;"), "manifest must not inline full contents");
    }

    #[test]
    fn petpack_detection() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!is_petpack(&dir.path().join("nope.petpack"))); // missing file
        let zip = dir.path().join("cat.petpack");
        std::fs::write(&zip, b"PK").unwrap();
        assert!(is_petpack(&zip));
        let folder = dir.path().join("skin");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("manifest.json"), b"{}").unwrap();
        assert!(is_petpack(&folder));
    }
}
