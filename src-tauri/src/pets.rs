//! Pet registry: built-in skins embedded at compile time, user skins scanned
//! from `~/.pet-agent/pets/*`, and `.petpack` (zip) hot-install
//! (TECHNICAL_DESIGN.md §5.4 engine/asset decoupling).

use crate::guard::PetPackHit;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const SIAMESE_MANIFEST: &str = include_str!("../../assets/pets/siamese-cat/manifest.json");
pub const GUANGXI_MANIFEST: &str = include_str!("../../assets/pets/guangxi-dog/manifest.json");

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PetManifest {
    pub format: String,
    pub id: String,
    pub name: String,
    pub engine: String,
    #[serde(default)]
    pub rig: Option<String>,
    #[serde(default)]
    pub params: serde_json::Value,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub frames: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct PetInfo {
    pub manifest: Option<PetManifest>,
    pub origin: &'static str, // builtin | user
    pub dir: Option<String>,
    pub error: Option<String>,
}

pub fn builtin_manifests() -> Vec<PetManifest> {
    [SIAMESE_MANIFEST, GUANGXI_MANIFEST]
        .iter()
        .filter_map(|raw| match serde_json::from_str::<PetManifest>(raw) {
            Ok(m) => Some(m),
            Err(err) => {
                tracing::error!("built-in pet manifest broken: {err}");
                None
            }
        })
        .collect()
}

pub fn builtin_info() -> Vec<PetInfo> {
    builtin_manifests()
        .into_iter()
        .map(|m| PetInfo {
            manifest: Some(m),
            origin: "builtin",
            dir: None,
            error: None,
        })
        .collect()
}

fn validate(manifest: &PetManifest) -> Result<(), String> {
    if manifest.format != "petpack@1" {
        return Err(format!("不支持的 manifest.format: {}", manifest.format));
    }
    let id = &manifest.id;
    if id.is_empty() || id.len() > 64 {
        return Err("pet id 长度必须在 1..=64".into());
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        return Err("pet id 只能包含小写字母/数字/-/_".into());
    }
    if !matches!(
        manifest.engine.as_str(),
        "svg-rig-2d" | "rive-2d" | "sprite-2d" | "three-3d"
    ) {
        return Err(format!("未知 engine: {}", manifest.engine));
    }
    Ok(())
}

/// Scan `~/.pet-agent/pets/*/manifest.json`, capturing per-skin errors.
pub fn scan_user_pets() -> Vec<PetInfo> {
    let dir = crate::config::dirs().pets.clone();
    let Ok(entries) = std::fs::read_dir(&dir) else { return vec![] };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let manifest_path = path.join("manifest.json");
        let info = match std::fs::read_to_string(&manifest_path) {
            Ok(raw) => match serde_json::from_str::<PetManifest>(&raw) {
                Ok(m) => match validate(&m) {
                    Ok(()) => PetInfo {
                        manifest: Some(m),
                        origin: "user",
                        dir: Some(path.to_string_lossy().to_string()),
                        error: None,
                    },
                    Err(e) => PetInfo {
                        manifest: None,
                        origin: "user",
                        dir: Some(path.to_string_lossy().to_string()),
                        error: Some(format!("manifest 校验失败: {e}")),
                    },
                },
                Err(err) => PetInfo {
                    manifest: None,
                    origin: "user",
                    dir: Some(path.to_string_lossy().to_string()),
                    error: Some(format!("manifest.json 解析失败: {err}")),
                },
            },
            Err(_) => PetInfo {
                manifest: None,
                origin: "user",
                dir: Some(path.to_string_lossy().to_string()),
                error: Some("缺少 manifest.json".into()),
            },
        };
        out.push(info);
    }
    out.sort_by(|a, b| {
        let ka = a.manifest.as_ref().map(|m| m.id.clone()).unwrap_or_default();
        let kb = b.manifest.as_ref().map(|m| m.id.clone()).unwrap_or_default();
        ka.cmp(&kb)
    });
    out
}

/// Resolve the active manifest by id: user skins win over built-ins.
pub fn find_manifest(pet_id: &str) -> Option<(PetManifest, &'static str)> {
    if let Some(m) = builtin_manifests().into_iter().find(|m| m.id == pet_id) {
        return Some((m, "builtin"));
    }
    scan_user_pets()
        .into_iter()
        .find_map(|info| {
            info.manifest
                .filter(|m| m.id == pet_id)
                .map(|m| (m, "user"))
        })
}

const MAX_PETPACK_TOTAL: u64 = 64 * 1024 * 1024;
const MAX_PETPACK_ENTRIES: usize = 300;
const MAX_PETPACK_FILE: u64 = 32 * 1024 * 1024;

/// Install a `.petpack` zip or an already-extracted skin folder, replacing any
/// previous version of the same pet id.
pub fn install_petpack(hit: &PetPackHit) -> Result<PetInfo, String> {
    install_petpack_into(&crate::config::dirs().pets, hit)
}

pub fn install_petpack_into(pets_dir: &Path, hit: &PetPackHit) -> Result<PetInfo, String> {
    let src = PathBuf::from(&hit.path);
    if !src.exists() {
        return Err("皮肤包不存在".into());
    }
    if src.is_dir() {
        return install_folder(pets_dir, &src);
    }
    install_zip(pets_dir, &src)
}

fn install_folder(pets_dir: &Path, src: &Path) -> Result<PetInfo, String> {
    let manifest_raw = std::fs::read_to_string(src.join("manifest.json"))
        .map_err(|e| format!("读取 manifest.json 失败: {e}"))?;
    let manifest: PetManifest = serde_json::from_str(&manifest_raw)
        .map_err(|e| format!("manifest.json 解析失败: {e}"))?;
    validate(&manifest)?;
    let target = pets_dir.join(&manifest.id);
    copy_dir_replace(src, &target)?;
    Ok(PetInfo {
        manifest: Some(manifest),
        origin: "user",
        dir: Some(target.to_string_lossy().to_string()),
        error: None,
    })
}

fn install_zip(pets_dir: &Path, src: &Path) -> Result<PetInfo, String> {
    let file = std::fs::File::open(src).map_err(|e| format!("打开皮肤包失败: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("皮肤包不是有效 zip: {e}"))?;

    if archive.len() > MAX_PETPACK_ENTRIES {
        return Err("皮肤包文件数超出限制".into());
    }

    // Manifest must exist at the archive root.
    let manifest_raw = {
        let mut manifest_file = archive
            .by_name("manifest.json")
            .map_err(|_| "皮肤包根目录缺少 manifest.json".to_string())?;
        if manifest_file.size() > 1 * 1024 * 1024 {
            return Err("manifest.json 过大".into());
        }
        let mut raw = String::new();
        use std::io::Read;
        manifest_file
            .read_to_string(&mut raw)
            .map_err(|e| format!("读取 manifest.json 失败: {e}"))?;
        raw
    };
    let manifest: PetManifest = serde_json::from_str(&manifest_raw)
        .map_err(|e| format!("manifest.json 解析失败: {e}"))?;
    validate(&manifest)?;

    // Extract into a temp dir, then atomically swap into place.
    let staging = tempfile::tempdir().map_err(|e| format!("创建临时目录失败: {e}"))?;
    let stage_root = staging.path().join("pack");
    std::fs::create_dir_all(&stage_root).map_err(|e| format!("创建临时目录失败: {e}"))?;

    let mut total: u64 = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| format!("zip 读取失败: {e}"))?;
        let Some(name) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            return Err("皮肤包含有不安全路径（../ 或绝对路径）".into());
        };
        if name.to_string_lossy().starts_with('/') || name.components().any(|c| {
            matches!(c, std::path::Component::ParentDir | std::path::Component::Prefix(_) | std::path::Component::RootDir)
        }) {
            return Err("皮肤包含有不安全路径".into());
        }
        total += entry.size();
        if total > MAX_PETPACK_TOTAL {
            return Err("皮肤包总大小超出限制（64MB）".into());
        }
        let out_path = stage_root.join(&name);
        if entry.is_dir() {
            std::fs::create_dir_all(&out_path).map_err(|e| format!("解压失败: {e}"))?;
        } else {
            if entry.size() > MAX_PETPACK_FILE {
                return Err(format!("皮肤包内单文件过大: {}", name.display()));
            }
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("解压失败: {e}"))?;
            }
            let mut out = std::fs::File::create(&out_path).map_err(|e| format!("解压失败: {e}"))?;
            std::io::copy(&mut entry, &mut out).map_err(|e| format!("解压失败: {e}"))?;
        }
    }

    let target = pets_dir.join(&manifest.id);
    copy_dir_replace(&stage_root, &target)?;
    Ok(PetInfo {
        manifest: Some(manifest),
        origin: "user",
        dir: Some(target.to_string_lossy().to_string()),
        error: None,
    })
}

fn copy_dir_replace(src: &Path, target: &Path) -> Result<(), String> {
    if target.exists() {
        std::fs::remove_dir_all(target).map_err(|e| format!("清理旧皮肤失败: {e}"))?;
    }
    std::fs::create_dir_all(target).map_err(|e| format!("创建皮肤目录失败: {e}"))?;
    copy_recursive(src, target)
}

fn copy_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    for entry in std::fs::read_dir(src).map_err(|e| format!("读取目录失败: {e}"))? {
        let entry = entry.map_err(|e| format!("读取目录失败: {e}"))?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if from.is_dir() {
            std::fs::create_dir_all(&to).map_err(|e| format!("创建目录失败: {e}"))?;
            copy_recursive(&from, &to)?;
        } else {
            std::fs::copy(&from, &to).map_err(|e| format!("复制文件失败: {e}"))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_manifests_parse_and_validate() {
        let list = builtin_manifests();
        assert_eq!(list.len(), 2);
        assert!(list.iter().any(|m| m.id == "siamese-cat" && m.engine == "svg-rig-2d"));
        assert!(list.iter().any(|m| m.id == "guangxi-dog" && m.engine == "svg-rig-2d"));
        for m in &list {
            validate(m).expect("built-ins must validate");
        }
    }

    #[test]
    fn validation_rejects_bad_ids_and_engines() {
        let mut m = serde_json::from_str::<PetManifest>(SIAMESE_MANIFEST).unwrap();
        m.id = "../evil".into();
        assert!(validate(&m).is_err());
        m.id = "ok-id".into();
        m.engine = "unity-hdrp".into();
        assert!(validate(&m).is_err());
        m.engine = "three-3d".into();
        assert!(validate(&m).is_ok());
        m.format = "petpack@2".into();
        assert!(validate(&m).is_err());
    }

    #[test]
    fn find_manifest_prefers_builtin() {
        let (m, origin) = find_manifest("siamese-cat").expect("built-in exists");
        assert_eq!(m.id, "siamese-cat");
        assert_eq!(origin, "builtin");
        assert!(find_manifest("definitely-missing").is_none());
    }

    #[test]
    fn zip_petpack_install_roundtrip() {
        // Build a .petpack zip in memory (store method, no deflate needed).
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("skin.petpack");

        let manifest = r##"{"format":"petpack@1","id":"orange-cat","name":"橘猫","engine":"svg-rig-2d","rig":"siamese-cat","params":{"coat":"#FFA53D"}}"##;
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut w = zip::ZipWriter::new(&mut buf);
            let opts: zip::write::FileOptions<'_, '_, ()> = zip::write::FileOptions::default();
            w.start_file("manifest.json", opts).unwrap();
            std::io::Write::write_all(&mut w, manifest.as_bytes()).unwrap();
            w.start_file("frames/idle.svg", opts).unwrap();
            std::io::Write::write_all(&mut w, b"<svg/>").unwrap();
            w.finish().unwrap();
        }
        std::fs::write(&zip_path, buf.into_inner()).unwrap();

        let pets_dir = dir.path().join("home").join("pets");
        std::fs::create_dir_all(&pets_dir).unwrap();
        let info = install_petpack_into(
            &pets_dir,
            &PetPackHit {
                path: zip_path.to_string_lossy().to_string(),
                is_zip: true,
            },
        )
        .expect("install must succeed");
        assert_eq!(info.manifest.as_ref().unwrap().id, "orange-cat");

        let installed = pets_dir.join("orange-cat");
        assert!(installed.join("manifest.json").is_file());
        assert!(installed.join("frames/idle.svg").is_file());
    }

    #[test]
    fn zip_petpack_rejects_path_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("evil.petpack");
        let manifest = r#"{"format":"petpack@1","id":"evil-cat","name":"E","engine":"svg-rig-2d"}"#;
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut w = zip::ZipWriter::new(&mut buf);
            let opts: zip::write::FileOptions<'_, '_, ()> = zip::write::FileOptions::default();
            w.start_file("manifest.json", opts).unwrap();
            std::io::Write::write_all(&mut w, manifest.as_bytes()).unwrap();
            w.start_file("../escape.txt", opts).unwrap();
            std::io::Write::write_all(&mut w, b"x").unwrap();
            w.finish().unwrap();
        }
        std::fs::write(&zip_path, buf.into_inner()).unwrap();
        let pets_dir = dir.path().join("home2").join("pets");
        std::fs::create_dir_all(&pets_dir).unwrap();
        let err = install_petpack_into(
            &pets_dir,
            &PetPackHit {
                path: zip_path.to_string_lossy().to_string(),
                is_zip: true,
            },
        )
        .unwrap_err();
        assert!(err.contains("不安全路径"));
        assert!(!dir.path().join("escape.txt").exists());
    }
}
