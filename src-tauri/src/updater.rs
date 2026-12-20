//! In-app updates.
//!
//! * Installed builds (NSIS / MSI) use the official Tauri updater: the signed installer is
//!   downloaded, its minisign signature is verified against the public key baked into the app,
//!   and it is installed in place.
//! * Portable builds cannot run an installer, so the signed `SunSync-Portable.zip` listed in the
//!   same `latest.json` is downloaded, verified with the same key, and its files are swapped in
//!   inside the app folder. `data/` and `portable.flag` are never touched.
//!
//! Nothing is sent besides a plain HTTPS GET to GitHub (no identifiers, no telemetry), and the
//! user always decides whether to install.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::Engine;
use futures_util::StreamExt;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};

const DEFAULT_ENDPOINT: &str =
    "https://github.com/SunLaria/SunSync/releases/latest/download/latest.json";
/// Portable packages may only come from this repository (the signature is checked as well).
const ALLOWED_DOWNLOAD_PREFIX: &str = "https://github.com/SunLaria/SunSync/releases/download/";
/// Hard cap for a portable package download.
const MAX_PORTABLE_BYTES: u64 = 400 * 1024 * 1024;

#[derive(Default)]
pub struct UpdateState {
    pending: Mutex<Option<PendingUpdate>>,
}

struct PendingUpdate {
    update: Update,
    portable: Option<PortableAsset>,
}

#[derive(Clone)]
struct PortableAsset {
    url: String,
    signature: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub notes: String,
    pub date: Option<String>,
    /// "installer" (NSIS/MSI/…) or "portable"
    pub mode: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload {
    phase: &'static str,
    downloaded: u64,
    total: Option<u64>,
}

fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe().ok()?.parent().map(|p| p.to_path_buf())
}

/// Same rule as `db::resolve_data_dir`: a `portable.flag` next to the exe (or `--portable`).
pub fn is_portable_install() -> bool {
    if std::env::args().any(|a| a == "--portable") {
        return true;
    }
    exe_dir().map(|d| d.join("portable.flag").exists()).unwrap_or(false)
}

/// Removes leftovers of a previous portable update (`*.old`), best effort.
pub fn cleanup_after_update() {
    let Some(dir) = exe_dir() else { return };
    fn walk(dir: &Path, depth: u32) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if depth < 3 && p.file_name().map(|n| n != "data").unwrap_or(true) {
                    walk(&p, depth + 1);
                }
            } else if p.extension().map(|e| e == "old").unwrap_or(false) {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
    walk(&dir, 0);
    let _ = std::fs::remove_dir_all(dir.join(".update-staging"));
}

fn updater_pubkey_text() -> Result<String, String> {
    let cfg: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
        .map_err(|e| format!("config: {e}"))?;
    let b64 = cfg["plugins"]["updater"]["pubkey"]
        .as_str()
        .ok_or_else(|| "updater public key is missing".to_string())?;
    let raw = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| format!("public key: {e}"))?;
    String::from_utf8(raw).map_err(|e| format!("public key: {e}"))
}

fn verify_signature(data: &[u8], signature_b64: &str) -> Result<(), String> {
    let pk = minisign_verify::PublicKey::decode(&updater_pubkey_text()?)
        .map_err(|e| format!("public key: {e}"))?;
    let sig_raw = base64::engine::general_purpose::STANDARD
        .decode(signature_b64.trim())
        .map_err(|e| format!("signature: {e}"))?;
    let sig_text = String::from_utf8(sig_raw).map_err(|e| format!("signature: {e}"))?;
    let sig = minisign_verify::Signature::decode(&sig_text).map_err(|e| format!("signature: {e}"))?;
    pk.verify(data, &sig, true)
        .map_err(|_| "The update's signature does not match, it was not installed.".to_string())
}

fn endpoint() -> String {
    // Debug builds only: lets QA point the check at a local test feed.
    if cfg!(debug_assertions) {
        if let Ok(v) = std::env::var("SUNSYNC_UPDATE_ENDPOINT") {
            if !v.trim().is_empty() {
                return v;
            }
        }
    }
    DEFAULT_ENDPOINT.to_string()
}

#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<Option<UpdateInfo>, String> {
    let url: url::Url = endpoint().parse().map_err(|e| format!("endpoint: {e}"))?;
    let updater = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;

    let found = updater.check().await.map_err(|e| e.to_string())?;
    let Some(update) = found else {
        *state.pending.lock().map_err(|e| e.to_string())? = None;
        return Ok(None);
    };

    let portable_mode = is_portable_install();
    let portable = update.raw_json.get("portable").and_then(|p| {
        Some(PortableAsset {
            url: p.get("url")?.as_str()?.to_string(),
            signature: p.get("signature")?.as_str()?.to_string(),
        })
    });
    if portable_mode && portable.is_none() {
        return Err("This release has no portable package yet.".to_string());
    }

    let info = UpdateInfo {
        version: update.version.clone(),
        current_version: update.current_version.clone(),
        notes: update.body.clone().unwrap_or_default(),
        date: update.date.map(|d| d.to_string()),
        mode: if portable_mode { "portable" } else { "installer" }.to_string(),
    };
    *state.pending.lock().map_err(|e| e.to_string())? = Some(PendingUpdate {
        update,
        portable: if portable_mode { portable } else { None },
    });
    Ok(Some(info))
}

#[tauri::command]
pub async fn update_install(app: AppHandle, state: State<'_, UpdateState>) -> Result<(), String> {
    let pending = state
        .pending
        .lock()
        .map_err(|e| e.to_string())?
        .take()
        .ok_or_else(|| "No update is ready. Check for updates first.".to_string())?;

    if let Some(asset) = pending.portable {
        return install_portable(&app, asset).await;
    }

    let mut downloaded: u64 = 0;
    let app_chunk = app.clone();
    let app_done = app.clone();
    pending
        .update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = app_chunk.emit(
                    "update-progress",
                    ProgressPayload { phase: "download", downloaded, total },
                );
            },
            move || {
                let _ = app_done.emit(
                    "update-progress",
                    ProgressPayload { phase: "install", downloaded: 0, total: None },
                );
            },
        )
        .await
        .map_err(|e| e.to_string())?;
    // On Windows the installer takes over and the app exits; elsewhere restart explicitly.
    app.restart();
}

async fn install_portable(app: &AppHandle, asset: PortableAsset) -> Result<(), String> {
    if !asset.url.starts_with(ALLOWED_DOWNLOAD_PREFIX) {
        return Err("Unexpected download location, update cancelled.".to_string());
    }
    let dir = exe_dir().ok_or_else(|| "Cannot locate the app folder.".to_string())?;

    // 1. Download (streamed, with progress)
    let client = reqwest::Client::builder()
        .user_agent("SunSync-updater")
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(&asset.url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Download failed: {e}"))?;
    let total = resp.content_length();
    if total.map(|t| t > MAX_PORTABLE_BYTES).unwrap_or(false) {
        return Err("The update package is unexpectedly large, cancelled.".to_string());
    }
    let mut bytes: Vec<u8> = Vec::with_capacity(total.unwrap_or(32 * 1024 * 1024) as usize);
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Download failed: {e}"))?;
        bytes.extend_from_slice(&chunk);
        if bytes.len() as u64 > MAX_PORTABLE_BYTES {
            return Err("The update package is unexpectedly large, cancelled.".to_string());
        }
        let _ = app.emit(
            "update-progress",
            ProgressPayload { phase: "download", downloaded: bytes.len() as u64, total },
        );
    }

    // 2. Verify BEFORE touching anything on disk
    verify_signature(&bytes, &asset.signature)?;
    let _ = app.emit(
        "update-progress",
        ProgressPayload { phase: "install", downloaded: bytes.len() as u64, total },
    );

    // 3. Swap the files (blocking IO)
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir_for_task = dir.clone();
    tokio::task::spawn_blocking(move || apply_portable_zip(&bytes, &dir_for_task))
        .await
        .map_err(|e| format!("Update task failed: {e}"))??;

    // 4. Relaunch the new exe a moment after this process has exited (single-instance guard)
    relaunch_later(&exe);
    app.exit(0);
    Ok(())
}

/// Files that belong to the user and must survive an update.
fn is_protected(rel: &Path) -> bool {
    let first = rel.components().next().map(|c| c.as_os_str().to_string_lossy().to_lowercase());
    matches!(first.as_deref(), Some("data") | Some("portable.flag") | Some(".update-staging"))
}

fn apply_portable_zip(bytes: &[u8], dir: &Path) -> Result<(), String> {
    let mut archive =
        zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| format!("Bad package: {e}"))?;

    // Stage everything first, so a corrupt package never leaves a half-updated folder.
    let staging = dir.join(".update-staging");
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;

    let mut staged: Vec<PathBuf> = Vec::new();
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| format!("Bad package: {e}"))?;
        // enclosed_name rejects absolute paths and `..` traversal
        let Some(rel) = file.enclosed_name() else { continue };
        if file.is_dir() || is_protected(&rel) {
            continue;
        }
        let out = staging.join(&rel);
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut buf = Vec::new();
        file.read_to_end(&mut buf).map_err(|e| format!("Bad package: {e}"))?;
        std::fs::write(&out, &buf).map_err(|e| e.to_string())?;
        staged.push(rel);
    }
    if !staged.iter().any(|r| r.to_string_lossy().to_lowercase().ends_with(".exe")) {
        let _ = std::fs::remove_dir_all(&staging);
        return Err("The package does not contain the app, cancelled.".to_string());
    }

    for rel in &staged {
        let from = staging.join(rel);
        let to = dir.join(rel);
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if to.exists() && std::fs::remove_file(&to).is_err() {
            // A running exe can be renamed but not deleted; clean the .old up on next start
            let mut old = to.clone().into_os_string();
            old.push(".old");
            let old = PathBuf::from(old);
            let _ = std::fs::remove_file(&old);
            std::fs::rename(&to, &old).map_err(|e| format!("Could not replace {}: {e}", rel.display()))?;
        }
        std::fs::rename(&from, &to)
            .or_else(|_| std::fs::copy(&from, &to).map(|_| ()))
            .map_err(|e| format!("Could not write {}: {e}", rel.display()))?;
    }
    let _ = std::fs::remove_dir_all(&staging);
    Ok(())
}

/// Marker argument passed to the freshly updated process so it waits for the old one to exit
/// (the single-instance guard would otherwise forward the launch to the dying process).
const RELAUNCH_ARG: &str = "--sunsync-relaunch";

/// Call first thing in `run()`.
pub fn wait_if_relaunched() {
    if std::env::args().any(|a| a == RELAUNCH_ARG) {
        std::thread::sleep(std::time::Duration::from_millis(2500));
    }
}

fn relaunch_later(exe: &Path) {
    let mut cmd = std::process::Command::new(exe);
    cmd.arg(RELAUNCH_ARG);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP: independent of this process, no console
        cmd.creation_flags(0x0000_0008 | 0x0000_0200);
    }
    let _ = cmd.spawn();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
        use std::io::Write;
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut w = zip::ZipWriter::new(&mut buf);
            let opts = zip::write::SimpleFileOptions::default();
            for (name, data) in files {
                w.start_file(*name, opts).unwrap();
                w.write_all(data).unwrap();
            }
            w.finish().unwrap();
        }
        buf.into_inner()
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sunsync-upd-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn portable_update_replaces_files_but_keeps_user_data() {
        let dir = tmp("keep");
        std::fs::create_dir_all(dir.join("data")).unwrap();
        std::fs::write(dir.join("data").join("sunsync.db"), b"MY CHATS").unwrap();
        std::fs::write(dir.join("portable.flag"), b"").unwrap();
        std::fs::write(dir.join("SunSync.exe"), b"old-exe").unwrap();

        let zip = make_zip(&[
            ("SunSync.exe", b"new-exe"),
            ("companion-dist/index.html", b"new-ui"),
            // a malicious/accidental package must not be able to overwrite user data
            ("data/sunsync.db", b"HACKED"),
            ("portable.flag", b"x"),
        ]);
        apply_portable_zip(&zip, &dir).unwrap();

        assert_eq!(std::fs::read(dir.join("SunSync.exe")).unwrap(), b"new-exe");
        assert_eq!(std::fs::read(dir.join("companion-dist/index.html")).unwrap(), b"new-ui");
        assert_eq!(std::fs::read(dir.join("data/sunsync.db")).unwrap(), b"MY CHATS");
        assert_eq!(std::fs::read(dir.join("portable.flag")).unwrap(), b"");
        assert!(!dir.join(".update-staging").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn package_without_an_exe_is_rejected_and_changes_nothing() {
        let dir = tmp("noexe");
        std::fs::write(dir.join("SunSync.exe"), b"old-exe").unwrap();
        let zip = make_zip(&[("readme.txt", b"hi")]);
        assert!(apply_portable_zip(&zip, &dir).is_err());
        assert_eq!(std::fs::read(dir.join("SunSync.exe")).unwrap(), b"old-exe");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn path_traversal_entries_are_ignored() {
        let dir = tmp("trav");
        let zip = make_zip(&[("SunSync.exe", b"new"), ("../evil.txt", b"x")]);
        apply_portable_zip(&zip, &dir).unwrap();
        assert!(!dir.parent().unwrap().join("evil.txt").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Manual pre-release check: `SUNSYNC_VERIFY_ZIP=release/SunSync-Portable.zip cargo test --lib
    /// verifies_release_zip -- --ignored` proves the shipped zip + .sig match the key baked into the app.
    #[test]
    #[ignore]
    fn verifies_release_zip() {
        let zip = std::env::var("SUNSYNC_VERIFY_ZIP").expect("set SUNSYNC_VERIFY_ZIP");
        let bytes = std::fs::read(&zip).unwrap();
        let sig = std::fs::read_to_string(format!("{zip}.sig")).unwrap();
        verify_signature(&bytes, &sig).expect("signature must verify with the baked-in public key");
        let mut tampered = bytes.clone();
        tampered[bytes.len() / 2] ^= 0xFF;
        assert!(verify_signature(&tampered, &sig).is_err(), "a modified zip must be rejected");
    }

    #[test]
    fn bad_signature_is_rejected() {
        assert!(verify_signature(b"payload", "not-a-signature").is_err());
    }
}
