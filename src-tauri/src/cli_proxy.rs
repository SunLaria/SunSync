//! "Subscription via CLI" provider: runs the user's own, already signed-in `claude` CLI
//! (Claude Code) as a child process and streams its answer through the same
//! `ai-stream-chunk` event the HTTP proxy uses. SunSync never sees or stores subscription
//! credentials — the CLI owns the login.
//!
//! Safety: only a fixed allow-list of CLI names can be launched (never a path or command
//! from the webview), the prompt goes through stdin, tools are disabled (except read-only
//! access to the temp folder holding attached images), and the process runs in an empty
//! temp directory.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::oneshot;

use crate::ai_proxy::StreamChunkEvent;
use crate::state::AppState;

const ALLOWED_CLIS: &[&str] = &["claude"];
const MAX_PROMPT_BYTES: usize = 8 * 1024 * 1024;
const MAX_IMAGES: usize = 8;
const MAX_IMAGE_B64_BYTES: usize = 24 * 1024 * 1024;
const DEFAULT_TIMEOUT_SECS: u64 = 300;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliImage {
    pub mime_type: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliChatRequest {
    pub request_id: String,
    pub cli: String,
    pub model: Option<String>,
    pub system_prompt: String,
    pub prompt: String,
    #[serde(default)]
    pub images: Vec<CliImage>,
    pub timeout_ms: Option<u64>,
}

fn candidate_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    // GUI apps (especially on macOS) do not inherit the shell PATH: add the usual install spots
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    if let Some(home) = home.map(PathBuf::from) {
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join(".claude").join("local"));
        dirs.push(home.join(".npm-global").join("bin"));
        dirs.push(home.join(".bun").join("bin"));
        dirs.push(home.join("bin"));
    }
    #[cfg(target_os = "macos")]
    {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
    }
    #[cfg(windows)]
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    dirs
}

fn resolve_cli(cli: &str) -> Result<PathBuf, String> {
    if !ALLOWED_CLIS.contains(&cli) {
        return Err(format!("Unsupported CLI '{cli}'"));
    }
    let names: &[&str] = if cfg!(windows) {
        &["claude.exe", "claude.cmd"]
    } else {
        &["claude"]
    };
    for dir in candidate_dirs() {
        for name in names {
            let p = dir.join(name);
            if p.is_file() {
                return Ok(p);
            }
        }
    }
    Err("The 'claude' CLI was not found. Install Claude Code and run `claude` once to sign in.".to_string())
}

fn base_command(path: &Path) -> Command {
    let mut cmd = Command::new(path);
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    cmd
}

pub async fn detect(cli: String) -> Result<CliStatus, String> {
    let Ok(path) = resolve_cli(&cli) else {
        return Ok(CliStatus { found: false, path: None, version: None });
    };
    let out = tokio::time::timeout(
        Duration::from_secs(10),
        base_command(&path).arg("--version").stdin(Stdio::null()).output(),
    )
    .await;
    let version = match out {
        Ok(Ok(o)) if o.status.success() => {
            Some(String::from_utf8_lossy(&o.stdout).trim().to_string())
        }
        _ => None,
    };
    Ok(CliStatus {
        found: true,
        path: Some(path.to_string_lossy().to_string()),
        version,
    })
}

fn ext_for_mime(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => "png",
    }
}

fn emit(app: &AppHandle, request_id: &str, chunk: Option<String>, done: bool, error: Option<String>) {
    let _ = app.emit(
        "ai-stream-chunk",
        StreamChunkEvent {
            request_id: request_id.to_string(),
            chunk,
            done,
            status: if done && error.is_none() { Some(200) } else { None },
            error,
        },
    );
}

/// Pulls streamed text out of one `stream-json` line. Returns `(delta, final_result)`.
fn parse_line(line: &str) -> (Option<String>, Option<String>, Option<String>) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
        return (None, None, None);
    };
    match v.get("type").and_then(|t| t.as_str()) {
        Some("stream_event") => {
            let delta = v
                .pointer("/event/delta")
                .filter(|d| d.get("type").and_then(|t| t.as_str()) == Some("text_delta"))
                .and_then(|d| d.get("text"))
                .and_then(|t| t.as_str())
                .map(str::to_string);
            (delta, None, None)
        }
        Some("result") => {
            let is_error = v.get("is_error").and_then(|b| b.as_bool()).unwrap_or(false);
            let text = v.get("result").and_then(|r| r.as_str()).map(str::to_string);
            if is_error {
                (None, None, Some(text.unwrap_or_else(|| "The CLI reported an error".into())))
            } else {
                (None, text, None)
            }
        }
        _ => (None, None, None),
    }
}

pub async fn stream_chat(
    app: AppHandle,
    state: &AppState,
    req: CliChatRequest,
) -> Result<(), String> {
    let request_id = req.request_id.clone();
    let fail = |app: &AppHandle, msg: String| {
        emit(app, &request_id, None, true, Some(msg.clone()));
        Err::<(), String>(msg)
    };

    if req.prompt.len() > MAX_PROMPT_BYTES || req.images.len() > MAX_IMAGES {
        return fail(&app, "Request is too large for the CLI provider".into());
    }
    let path = match resolve_cli(&req.cli) {
        Ok(p) => p,
        Err(e) => return fail(&app, e),
    };

    // Private empty working dir; attached images are written here and removed afterwards
    let work = std::env::temp_dir().join(format!("sunsync-cli-{}", uuid::Uuid::new_v4()));
    if let Err(e) = std::fs::create_dir_all(&work) {
        return fail(&app, format!("Could not create a temp folder: {e}"));
    }
    let result = run(&app, state, &req, &path, &work).await;
    let _ = std::fs::remove_dir_all(&work);
    match result {
        Ok(()) => Ok(()),
        Err(e) => fail(&app, e),
    }
}

async fn run(
    app: &AppHandle,
    state: &AppState,
    req: &CliChatRequest,
    path: &Path,
    work: &Path,
) -> Result<(), String> {
    let request_id = &req.request_id;

    let mut prompt = req.prompt.clone();
    let mut image_note = String::new();
    for (i, img) in req.images.iter().enumerate() {
        if img.data_base64.len() > MAX_IMAGE_B64_BYTES {
            return Err("An attached image is too large".into());
        }
        let bytes = BASE64
            .decode(img.data_base64.as_bytes())
            .map_err(|e| format!("Invalid image payload: {e}"))?;
        let file = work.join(format!("image-{}.{}", i + 1, ext_for_mime(&img.mime_type)));
        std::fs::write(&file, bytes).map_err(|e| format!("Could not write image: {e}"))?;
        image_note.push_str(&format!("\n- {}", file.to_string_lossy()));
    }
    if !image_note.is_empty() {
        prompt.push_str(&format!(
            "\n\n[Attached images — open each file with the Read tool before answering:{image_note}\n]"
        ));
    }

    let mut cmd = base_command(path);
    cmd.current_dir(work)
        .args(["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"])
        // No MCP connectors, skills or saved sessions: this is a plain, tool-less chat completion
        .args(["--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]);
    if let Some(model) = req.model.as_deref().filter(|m| !m.trim().is_empty()) {
        if !model
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '[' | ']'))
        {
            return Err("Invalid model name".into());
        }
        cmd.args(["--model", model]);
    }
    if !req.system_prompt.trim().is_empty() {
        cmd.args(["--append-system-prompt", req.system_prompt.as_str()]);
    }
    if req.images.is_empty() {
        cmd.args(["--tools", ""]);
    } else {
        cmd.args(["--tools", "Read"]).arg("--add-dir").arg(work);
    }
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not start the claude CLI: {e}"))?;

    let mut stdin = child.stdin.take().ok_or("No stdin on child process")?;
    let prompt_bytes = prompt.into_bytes();
    tokio::spawn(async move {
        let _ = stdin.write_all(&prompt_bytes).await;
        let _ = stdin.shutdown().await;
    });

    let stdout = child.stdout.take().ok_or("No stdout on child process")?;
    let mut stderr = child.stderr.take().ok_or("No stderr on child process")?;
    let stderr_task = tokio::spawn(async move {
        let mut buf = String::new();
        let _ = (&mut stderr).take(16 * 1024).read_to_string(&mut buf).await;
        buf
    });

    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    state
        .stream_cancels
        .lock()
        .map_err(|e| e.to_string())?
        .insert(request_id.clone(), cancel_tx);

    let timeout = Duration::from_millis(
        req.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_SECS * 1000).clamp(10_000, 900_000),
    );
    let mut lines = BufReader::new(stdout).lines();
    let mut streamed_any = false;
    let mut final_text: Option<String> = None;
    let mut cli_error: Option<String> = None;
    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);

    let outcome: Result<(), String> = loop {
        tokio::select! {
            _ = &mut cancel_rx => {
                let _ = child.kill().await;
                emit(app, request_id, None, true, Some("CANCELLED".into()));
                clear_cancel(state, request_id);
                return Ok(());
            }
            _ = &mut deadline => {
                let _ = child.kill().await;
                break Err("TIMEOUT: the claude CLI took too long to respond".into());
            }
            line = lines.next_line() => match line {
                Ok(Some(line)) => {
                    let (delta, result, err) = parse_line(&line);
                    if let Some(d) = delta {
                        streamed_any = true;
                        emit(app, request_id, Some(d), false, None);
                    }
                    if result.is_some() { final_text = result; }
                    if err.is_some() { cli_error = err; }
                }
                Ok(None) => break Ok(()),
                Err(e) => break Err(format!("Failed reading CLI output: {e}")),
            }
        }
    };
    clear_cancel(state, request_id);
    outcome?;

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let stderr_text = stderr_task.await.unwrap_or_default();
    if let Some(e) = cli_error {
        return Err(e);
    }
    if !status.success() && !streamed_any && final_text.is_none() {
        let hint = stderr_text.trim();
        return Err(if hint.is_empty() {
            format!("The claude CLI exited with {status}. Is it signed in? Run `claude` once in a terminal.")
        } else {
            hint.chars().take(600).collect()
        });
    }
    // Some CLI versions do not emit partial deltas: fall back to the final text
    if !streamed_any {
        if let Some(text) = final_text {
            emit(app, request_id, Some(text), false, None);
        }
    }
    emit(app, request_id, None, true, None);
    Ok(())
}

fn clear_cancel(state: &AppState, request_id: &str) {
    if let Ok(mut c) = state.stream_cancels.lock() {
        c.remove(request_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allow_listed_clis_resolve() {
        assert!(resolve_cli("powershell").is_err());
        assert!(resolve_cli("../../evil").is_err());
    }

    #[test]
    fn parses_stream_json_lines() {
        let delta = r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}}"#;
        assert_eq!(parse_line(delta).0.as_deref(), Some("Hi"));
        let result = r#"{"type":"result","is_error":false,"result":"Done"}"#;
        assert_eq!(parse_line(result).1.as_deref(), Some("Done"));
        let bad = r#"{"type":"result","is_error":true,"result":"Not logged in"}"#;
        assert_eq!(parse_line(bad).2.as_deref(), Some("Not logged in"));
        assert_eq!(parse_line("not json"), (None, None, None));
    }
}
