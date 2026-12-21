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

const ALLOWED_CLIS: &[&str] = &["claude", "codex", "agy"];
/// agy takes the prompt as an argument (no stdin); keep it under the Windows command-line limit.
const AGY_MAX_PROMPT_CHARS: usize = 24_000;
const MAX_PROMPT_BYTES: usize = 8 * 1024 * 1024;
const MAX_IMAGES: usize = 8;
const MAX_IMAGE_B64_BYTES: usize = 24 * 1024 * 1024;
const DEFAULT_TIMEOUT_SECS: u64 = 300;
#[cfg(not(test))]
const MIN_TIMEOUT_MS: u64 = 10_000;
#[cfg(test)]
const MIN_TIMEOUT_MS: u64 = 200;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    /// Some(false) = installed but signed out; None = unknown
    pub logged_in: Option<bool>,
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
    /// low | medium | high | xhigh (None = the CLI's own default)
    #[serde(default)]
    pub effort: Option<String>,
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
        dirs.push(home.join(".gemini").join("bin")); // Antigravity CLI (agy)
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
    let names: Vec<String> = if cfg!(windows) {
        vec![format!("{cli}.exe"), format!("{cli}.cmd")]
    } else {
        vec![cli.to_string()]
    };
    for dir in candidate_dirs() {
        for name in &names {
            let p = dir.join(name);
            if p.is_file() {
                return Ok(p);
            }
        }
    }
    Err(format!(
        "The '{cli}' CLI was not found. {}",
        install_hint(cli)
    ))
}

fn install_hint(cli: &str) -> &'static str {
    match cli {
        "claude" => "Install Claude Code (npm i -g @anthropic-ai/claude-code) and run `claude` once to sign in.",
        "codex" => "Install Codex (npm i -g @openai/codex) and run `codex login`.",
        "agy" => "Install the Antigravity CLI (comes with Antigravity IDE) and run `agy login`.",
        _ => "Install the CLI and sign in once from a terminal.",
    }
}

/// Test/QA switch: SUNSYNC_CLI_HOME makes the CLIs see an empty home (no saved logins),
/// without touching the real accounts.
fn isolated_home() -> Option<std::path::PathBuf> {
    std::env::var_os("SUNSYNC_CLI_HOME").map(std::path::PathBuf::from)
}

/// npm installs CLIs on Windows as `name.cmd` shims. Running a shim means `cmd.exe` + extra console
/// hosts for every call; launching what the shim points at (`something.exe`, or `node script.js`)
/// is quieter and faster. Returns None for anything it does not recognise (the caller then runs the
/// original path exactly as before).
#[cfg(windows)]
fn resolve_npm_shim(path: &Path) -> Option<(PathBuf, Vec<std::ffi::OsString>)> {
    if !path.extension().map(|e| e.eq_ignore_ascii_case("cmd")).unwrap_or(false) {
        return None;
    }
    let dir = path.parent()?;
    let text = std::fs::read_to_string(path).ok()?;
    // The shim ends with: "%dp0%\relative\target" %*   (or  "%_prog%"  "%dp0%\script.js" %*)
    let marker = "%dp0%\\";
    // The real command is the LAST such reference (earlier ones are `IF EXIST "%dp0%\node.exe"` checks)
    let target_rel = text
        .match_indices(marker)
        .filter_map(|(i, _)| {
            let rest = &text[i + marker.len()..];
            let end = rest.find('"')?;
            Some(rest[..end].to_string())
        })
        .filter(|r| {
            let l = r.to_ascii_lowercase();
            (l.ends_with(".exe") && l != "node.exe") || l.ends_with(".js")
        })
        .last()?;
    if target_rel.contains("..") || target_rel.contains(':') || target_rel.starts_with(['\\', '/']) {
        return None;
    }
    let target = dir.join(&target_rel);
    if !target.is_file() {
        return None;
    }
    if target_rel.to_ascii_lowercase().ends_with(".exe") {
        return Some((target, vec![]));
    }
    // JavaScript entry point: needs node (next to the shim, else on PATH)
    let node = {
        let local = dir.join("node.exe");
        if local.is_file() {
            local
        } else {
            candidate_dirs()
                .into_iter()
                .map(|d| d.join("node.exe"))
                .find(|p| p.is_file())?
        }
    };
    Some((node, vec![target.into_os_string()]))
}

fn base_command(path: &Path) -> Command {
    #[cfg(windows)]
    let (program, prefix_args) = resolve_npm_shim(path).unwrap_or((path.to_path_buf(), vec![]));
    #[cfg(not(windows))]
    let (program, prefix_args): (PathBuf, Vec<std::ffi::OsString>) = (path.to_path_buf(), vec![]);

    let mut cmd = Command::new(&program);
    cmd.args(&prefix_args);
    cmd.kill_on_drop(true);
    // Claude Code may start a background self-update when it has not been used for a while.
    // Not something SunSync's short-lived calls should trigger (your own terminal use is unaffected).
    let is_claude = path
        .file_stem()
        .map(|n| n.eq_ignore_ascii_case("claude"))
        .unwrap_or(false);
    if is_claude {
        cmd.env("DISABLE_AUTOUPDATER", "1");
    }
    // agy's own background updater opens a visible terminal window (at most every 15 minutes).
    // It only honours the exact value "true"; "1" is silently ignored.
    let is_agy = path
        .file_stem()
        .map(|n| n.eq_ignore_ascii_case("agy"))
        .unwrap_or(false);
    if is_agy {
        cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    }
    if let Some(h) = isolated_home() {
        cmd.env("USERPROFILE", &h)
            .env("HOME", &h)
            .env("CODEX_HOME", h.join(".codex"))
            .env("CLAUDE_CONFIG_DIR", h.join(".claude"));
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    cmd
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliModel {
    pub id: String,
    pub label: String,
    pub supports_vision: bool,
}

/// Premium models the signed-in account can actually use, straight from the CLI.
pub async fn list_models(cli: String) -> Result<Vec<CliModel>, String> {
    let path = resolve_cli(&cli)?;
    let model = |id: &str, label: &str, vision: bool| CliModel {
        id: id.to_string(),
        label: label.to_string(),
        supports_vision: vision,
    };
    match cli.as_str() {
        // Claude Code has no list command: its aliases always point to the newest model
        "claude" => Ok(vec![
            model("opus", "Claude Opus (latest)", true),
            model("sonnet", "Claude Sonnet (latest)", true),
            model("haiku", "Claude Haiku (latest)", true),
        ]),
        "codex" => {
            let out = run_for_output(&path, &["debug", "models"]).await?;
            let v: serde_json::Value = serde_json::from_str(&out).map_err(|e| format!("Bad model list: {e}"))?;
            let mut rows: Vec<(i64, CliModel)> = v
                .get("models")
                .and_then(|m| m.as_array())
                .map(|a| a.as_slice())
                .unwrap_or(&[])
                .iter()
                .filter(|m| m.get("visibility").and_then(|x| x.as_str()) == Some("list"))
                .filter_map(|m| {
                    let slug = m.get("slug")?.as_str()?;
                    let name = m.get("display_name").and_then(|x| x.as_str()).unwrap_or(slug);
                    let vision = m
                        .get("input_modalities")
                        .and_then(|x| x.as_array())
                        .is_some_and(|a| a.iter().any(|i| i.as_str() == Some("image")));
                    let prio = m.get("priority").and_then(|p| p.as_i64()).unwrap_or(99);
                    Some((prio, model(slug, name, vision)))
                })
                .collect();
            rows.sort_by_key(|(p, _)| *p);
            Ok(rows.into_iter().map(|(_, m)| m).collect())
        }
        "agy" => {
            let out = run_for_output(&path, &["models"]).await?;
            Ok(out
                .lines()
                .filter_map(|l| {
                    let (id, label) = l.split_once('\t')?;
                    let id = id.trim();
                    valid_model_name(id).then(|| model(id, label.trim(), true))
                })
                .collect())
        }
        other => Err(format!("Unsupported CLI '{other}'")),
    }
}

async fn run_for_output(path: &Path, args: &[&str]) -> Result<String, String> {
    let out = tokio::time::timeout(
        Duration::from_secs(30),
        base_command(path).args(args).stdin(Stdio::null()).output(),
    )
    .await
    .map_err(|_| "The CLI took too long to list models".to_string())?
    .map_err(|e| format!("Could not run the CLI: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().chars().take(300).collect());
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

pub async fn detect(cli: String) -> Result<CliStatus, String> {
    let Ok(path) = resolve_cli(&cli) else {
        return Ok(CliStatus { found: false, path: None, version: None, logged_in: None });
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
    let logged_in = login_state(&cli, &path).await;
    Ok(CliStatus {
        found: true,
        path: Some(path.to_string_lossy().to_string()),
        version,
        logged_in,
    })
}

/// Whether the CLI currently holds a signed-in account (never reads tokens, only asks the CLI).
async fn login_state(cli: &str, path: &Path) -> Option<bool> {
    let args: &[&str] = match cli {
        "claude" => &["auth", "status"],
        "codex" => &["login", "status"],
        // agy has no status command; listing models needs a signed-in account (the credentials
        // file is not removed on logout, so its presence says nothing)
        "agy" => &["models"],
        _ => return None,
    };
    let out = tokio::time::timeout(
        Duration::from_secs(10),
        base_command(path).args(args).stdin(Stdio::null()).output(),
    )
    .await
    .ok()?
    .ok()?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    )
    .to_lowercase();
    match cli {
        "agy" => {
            if out.status.success() { Some(true) }
            else if text.contains("sign in") { Some(false) }
            else { None }
        }
        "claude" => {
            if text.contains("\"loggedin\": true") || text.contains("\"loggedin\":true") { Some(true) }
            else if text.contains("\"loggedin\"") { Some(false) }
            else { None }
        }
        _ => Some(out.status.success() && text.contains("logged in")),
    }
}

/// Signs the user out of the CLI's own account (the CLI clears its own credentials).
pub async fn logout(cli: String) -> Result<(), String> {
    let path = resolve_cli(&cli)?;
    let args: &[&str] = match cli.as_str() {
        "claude" => &["auth", "logout"],
        "codex" | "agy" => &["logout"],
        _ => return Err("Unsupported CLI".into()),
    };
    let out = tokio::time::timeout(
        Duration::from_secs(30),
        base_command(&path).args(args).stdin(Stdio::null()).output(),
    )
    .await
    .map_err(|_| "Sign-out timed out".to_string())?
    .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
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

/// Pulls streamed text out of one JSON line of the given CLI.
/// Returns `(delta, final_result, error)`.
fn parse_line(cli: &str, line: &str) -> (Option<String>, Option<String>, Option<String>) {
    match cli {
        "codex" => parse_codex_line(line),
        "agy" => parse_agy_line(line),
        _ => parse_claude_line(line),
    }
}

/// `codex exec --json`: whole messages arrive as `item.completed` / `agent_message`.
fn parse_codex_line(line: &str) -> (Option<String>, Option<String>, Option<String>) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
        return (None, None, None);
    };
    match v.get("type").and_then(|t| t.as_str()) {
        Some("item.completed") => {
            let item = v.get("item");
            let kind = item.and_then(|i| i.get("type")).and_then(|t| t.as_str());
            let text = item.and_then(|i| i.get("text")).and_then(|t| t.as_str());
            match (kind, text) {
                (Some("agent_message"), Some(t)) if !t.is_empty() => (Some(t.to_string()), None, None),
                _ => (None, None, None),
            }
        }
        Some("turn.failed") => {
            let msg = v
                .pointer("/error/message")
                .and_then(|m| m.as_str())
                .unwrap_or("Codex reported an error");
            (None, None, Some(msg.to_string()))
        }
        Some("error") => {
            let msg = v.get("message").and_then(|m| m.as_str()).unwrap_or("Codex reported an error");
            (None, None, Some(msg.to_string()))
        }
        _ => (None, None, None),
    }
}

/// `agy --output-format=stream-json`: text arrives as `step_update`/`agent_response` deltas,
/// the run ends with a `result` event (`status` SUCCESS | ERROR).
fn parse_agy_line(line: &str) -> (Option<String>, Option<String>, Option<String>) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
        return (None, None, None);
    };
    match v.get("event").and_then(|e| e.as_str()) {
        Some("step_update") => {
            let step = v.get("step_update");
            let is_reply = step.and_then(|s| s.get("step_type")).and_then(|t| t.as_str())
                == Some("agent_response");
            let delta = step
                .and_then(|s| s.get("text_delta"))
                .and_then(|t| t.as_str())
                .filter(|t| !t.is_empty())
                .map(str::to_string);
            (if is_reply { delta } else { None }, None, None)
        }
        Some("result") => {
            let r = v.get("result");
            let status = r.and_then(|r| r.get("status")).and_then(|s| s.as_str()).unwrap_or("");
            if status.eq_ignore_ascii_case("SUCCESS") {
                let text = r.and_then(|r| r.get("response")).and_then(|t| t.as_str()).map(str::to_string);
                (None, text, None)
            } else {
                let msg = r
                    .and_then(|r| r.get("error"))
                    .and_then(|e| e.as_str())
                    .unwrap_or("The Antigravity CLI reported an error");
                (None, None, Some(msg.to_string()))
            }
        }
        _ => (None, None, None),
    }
}

fn parse_claude_line(line: &str) -> (Option<String>, Option<String>, Option<String>) {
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
    let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
    match state.stream_cancels.lock() {
        Ok(mut c) => {
            c.insert(request_id.clone(), cancel_tx);
        }
        Err(e) => return fail(&app, e.to_string()),
    }
    let sink = |chunk: Option<String>, done: bool, error: Option<String>| {
        emit(&app, &request_id, chunk, done, error)
    };
    let result = run(&req, &path, &work, cancel_rx, &sink).await;
    clear_cancel(state, &request_id);
    let _ = std::fs::remove_dir_all(&work);
    match result {
        Ok(()) => Ok(()),
        Err(e) => fail(&app, e),
    }
}

/// Model names are passed to the CLI as an argument: never let one look like a flag.
fn valid_model_name(model: &str) -> bool {
    !model.is_empty()
        && !model.starts_with('-')
        && model.len() <= 64
        && model
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '[' | ']'))
}

/// Writes attached images into `work` and returns their paths.
fn write_images(req: &CliChatRequest, work: &Path) -> Result<Vec<PathBuf>, String> {
    let mut files = Vec::new();
    for (i, img) in req.images.iter().enumerate() {
        if img.data_base64.len() > MAX_IMAGE_B64_BYTES {
            return Err("An attached image is too large".into());
        }
        let bytes = BASE64
            .decode(img.data_base64.as_bytes())
            .map_err(|e| format!("Invalid image payload: {e}"))?;
        let file = work.join(format!("image-{}.{}", i + 1, ext_for_mime(&img.mime_type)));
        std::fs::write(&file, bytes).map_err(|e| format!("Could not write image: {e}"))?;
        files.push(file);
    }
    Ok(files)
}

/// Builds the locked-down, non-interactive command for one CLI. Returns it with the text
/// that must be written to its stdin. Every CLI is run tool-less / read-only in `work`.
fn build_command(req: &CliChatRequest, path: &Path, work: &Path) -> Result<(Command, Option<String>), String> {
    let model = req.model.as_deref().map(str::trim).filter(|m| !m.is_empty() && *m != "default");
    if let Some(m) = model {
        if !valid_model_name(m) {
            return Err("Invalid model name".into());
        }
    }
    let effort = req
        .effort
        .as_deref()
        .filter(|e| matches!(*e, "low" | "medium" | "high" | "xhigh"));
    let images = write_images(req, work)?;
    let mut cmd = base_command(path);
    cmd.current_dir(work);
    let mut prompt = req.prompt.clone();

    match req.cli.as_str() {
        "claude" => {
            cmd.args(["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"])
                // No MCP connectors, skills or saved sessions: a plain, tool-less completion
                .args(["--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]);
            if let Some(m) = model {
                cmd.args(["--model", m]);
            }
            if let Some(e) = effort {
                cmd.args(["--effort", e]);
            }
            if !req.system_prompt.trim().is_empty() {
                let file = work.join("system.txt");
                std::fs::write(&file, &req.system_prompt)
                    .map_err(|e| format!("Could not write the system prompt: {e}"))?;
                cmd.arg("--append-system-prompt-file").arg(file);
            }
            if images.is_empty() {
                cmd.args(["--tools", ""]);
            } else {
                let list: String = images.iter().map(|f| format!("\n- {}", f.to_string_lossy())).collect();
                prompt.push_str(&format!(
                    "\n\n[Attached images — open each file with the Read tool before answering:{list}\n]"
                ));
                cmd.args(["--tools", "Read"]).arg("--add-dir").arg(work);
            }
        }
        "codex" => {
            cmd.args(["exec", "--json", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config"])
                .args(["--ignore-rules", "--color", "never", "-s", "read-only"])
                // No shell, plugins, apps or hooks: a plain chat completion
                .args(["--disable", "shell_tool", "--disable", "unified_exec"])
                .args(["--disable", "plugins", "--disable", "apps", "--disable", "hooks"]);
            if let Some(m) = model {
                cmd.args(["-m", m]);
            }
            if let Some(e) = effort {
                cmd.arg("-c").arg(format!("model_reasoning_effort=\"{e}\""));
            }
            for f in &images {
                cmd.arg("-i").arg(f);
            }
            if !req.system_prompt.trim().is_empty() {
                prompt = format!("[Instructions]\n{}\n[/Instructions]\n\n{prompt}", req.system_prompt);
            }
            cmd.arg("-"); // prompt from stdin
        }
        "agy" => {
            // `--mode=plan` is what blocks shell/edit tools: without it agy runs commands in print mode
            cmd.args(["--output-format=stream-json", "--no-server", "--mode=plan"])
                .arg(format!("--add-dir={}", work.to_string_lossy()));
            if let Some(m) = model {
                cmd.arg(format!("--model={m}"));
            }
            if !req.system_prompt.trim().is_empty() {
                prompt = format!("[Instructions]\n{}\n[/Instructions]\n\n{prompt}", req.system_prompt);
            }
            if !images.is_empty() {
                let list: String = images.iter().map(|f| format!("\n- {}", f.to_string_lossy())).collect();
                prompt.push_str(&format!("\n\n[Attached images (local files, look at them before answering):{list}\n]"));
            }
            // Keep the newest part when a long conversation exceeds the command-line limit
            if prompt.chars().count() > AGY_MAX_PROMPT_CHARS {
                let skip = prompt.chars().count() - AGY_MAX_PROMPT_CHARS;
                prompt = format!("[…earlier conversation omitted…]\n{}", prompt.chars().skip(skip).collect::<String>());
            }
            cmd.arg(format!("--print={prompt}"));
            return Ok((cmd, None)); // the prompt travels as an argument, nothing on stdin
        }
        other => return Err(format!("Unsupported CLI '{other}'")),
    }
    Ok((cmd, Some(prompt)))
}

/// Receives `(text chunk, done, error)` — the app forwards it as an `ai-stream-chunk` event.
type Sink<'a> = &'a (dyn Fn(Option<String>, bool, Option<String>) + Sync);

/// The CLI run itself, independent of Tauri so it can be tested against the real `claude`.
async fn run(
    req: &CliChatRequest,
    path: &Path,
    work: &Path,
    mut cancel_rx: oneshot::Receiver<()>,
    sink: Sink<'_>,
) -> Result<(), String> {
    let (mut cmd, stdin_text) = build_command(req, path, work)?;
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not start the {} CLI: {e}", req.cli))?;

    let mut stdin = child.stdin.take().ok_or("No stdin on child process")?;
    let prompt_bytes = stdin_text.unwrap_or_default().into_bytes();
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

    let timeout = Duration::from_millis(
        req.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_SECS * 1000).clamp(MIN_TIMEOUT_MS, 900_000),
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
                sink(None, true, Some("CANCELLED".into()));
                return Ok(());
            }
            _ = &mut deadline => {
                let _ = child.kill().await;
                break Err(format!("TIMEOUT: the {} CLI took too long to respond", req.cli));
            }
            line = lines.next_line() => match line {
                Ok(Some(line)) => {
                    let (delta, result, err) = parse_line(&req.cli, &line);
                    if let Some(d) = delta {
                        streamed_any = true;
                        sink(Some(d), false, None);
                    }
                    if result.is_some() { final_text = result; }
                    if err.is_some() { cli_error = err; }
                }
                Ok(None) => break Ok(()),
                Err(e) => break Err(format!("Failed reading CLI output: {e}")),
            }
        }
    };
    outcome?;

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let stderr_text = stderr_task.await.unwrap_or_default();
    if let Some(e) = cli_error {
        return Err(e);
    }
    if !status.success() && !streamed_any && final_text.is_none() {
        let hint = stderr_text.trim();
        return Err(if hint.is_empty() {
            format!("The {} CLI exited with {status}. Is it signed in? {}", req.cli, install_hint(&req.cli))
        } else {
            hint.chars().take(600).collect()
        });
    }
    // Some CLI versions do not emit partial deltas: fall back to the final text
    if !streamed_any {
        if let Some(text) = final_text {
            sink(Some(text), false, None);
        }
    }
    sink(None, true, None);
    Ok(())
}

fn clear_cancel(state: &AppState, request_id: &str) {
    if let Ok(mut c) = state.stream_cancels.lock() {
        c.remove(request_id);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn agy_updater_is_turned_off_with_the_only_value_it_accepts() {
        let value = |exe: &str| {
            base_command(Path::new(exe))
                .as_std()
                .get_envs()
                .find(|(k, _)| *k == "AGY_CLI_DISABLE_AUTO_UPDATE")
                .and_then(|(_, v)| v.map(|v| v.to_string_lossy().into_owned()))
        };
        assert_eq!(value("agy.exe").as_deref(), Some("true"));
        assert_eq!(value("codex.exe"), None);
    }

    #[cfg(windows)]
    fn shim_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sunsync-shim-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[cfg(windows)]
    #[test]
    fn npm_shim_pointing_to_exe_is_run_directly() {
        let d = shim_dir("exe");
        let bin = d.join("node_modules").join("pkg").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("tool.exe"), b"x").unwrap();
        let shim = d.join("tool.cmd");
        std::fs::write(&shim, "@ECHO off\r\nSETLOCAL\r\nCALL :find_dp0\r\n\"%dp0%\\node_modules\\pkg\\bin\\tool.exe\"   %*\r\n").unwrap();
        let (prog, args) = resolve_npm_shim(&shim).expect("recognised");
        assert!(prog.ends_with("tool.exe"));
        assert!(args.is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(windows)]
    #[test]
    fn npm_shim_pointing_to_js_runs_node_with_the_script() {
        let d = shim_dir("js");
        let bin = d.join("node_modules").join("pkg").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("tool.js"), b"x").unwrap();
        std::fs::write(d.join("node.exe"), b"x").unwrap();
        let shim = d.join("tool.cmd");
        std::fs::write(&shim, "IF EXIST \"%dp0%\\node.exe\" (\r\n  SET \"_prog=%dp0%\\node.exe\"\r\n)\r\n\"%_prog%\"  \"%dp0%\\node_modules\\pkg\\bin\\tool.js\" %*\r\n").unwrap();
        let (prog, args) = resolve_npm_shim(&shim).expect("recognised");
        assert!(prog.ends_with("node.exe"));
        assert_eq!(args.len(), 1);
        assert!(args[0].to_string_lossy().ends_with("tool.js"));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// On a machine with npm-installed CLIs, the real shims must resolve to a direct launch.
    #[cfg(windows)]
    #[test]
    fn real_npm_shims_resolve_without_cmd_exe() {
        for cli in ["claude", "codex"] {
            let Ok(path) = resolve_cli(cli) else { continue };
            if path.extension().map(|e| e.eq_ignore_ascii_case("cmd")).unwrap_or(false) {
                let (prog, _args) = resolve_npm_shim(&path)
                    .unwrap_or_else(|| panic!("{cli}: shim {} was not recognised", path.display()));
                assert!(
                    !prog.to_string_lossy().to_ascii_lowercase().ends_with("cmd.exe"),
                    "{cli} must not run through cmd.exe"
                );
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn unknown_or_unsafe_shims_fall_back_to_the_original_path() {
        let d = shim_dir("bad");
        let shim = d.join("tool.cmd");
        // target missing
        std::fs::write(&shim, "\"%dp0%\\node_modules\\nope\\tool.exe\" %*").unwrap();
        assert!(resolve_npm_shim(&shim).is_none());
        // path traversal must be refused even if the file exists
        std::fs::write(d.parent().unwrap().join("evil.exe"), b"x").unwrap();
        std::fs::write(&shim, "\"%dp0%\\..\\evil.exe\" %*").unwrap();
        assert!(resolve_npm_shim(&shim).is_none());
        // not a .cmd at all
        assert!(resolve_npm_shim(&d.join("tool.exe")).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    use super::*;
    use std::io::Cursor;

    #[test]
    fn only_allow_listed_clis_resolve() {
        assert!(resolve_cli("powershell").is_err());
        assert!(resolve_cli("../../evil").is_err());
    }

    // ---- Real-CLI integration tests: skipped automatically when `claude` is not installed ----

    #[derive(Default)]
    struct Collected {
        text: String,
        done: bool,
        error: Option<String>,
    }

    fn request(prompt: &str, model: &str, images: Vec<CliImage>) -> CliChatRequest {
        cli_request("claude", prompt, model, images)
    }

    fn cli_request(cli: &str, prompt: &str, model: &str, images: Vec<CliImage>) -> CliChatRequest {
        CliChatRequest {
            request_id: "test".into(),
            cli: cli.into(),
            model: Some(model.into()),
            system_prompt: String::new(),
            prompt: prompt.into(),
            images,
            timeout_ms: None,
            effort: None,
        }
    }

    /// Runs one request against the real CLI. `cancel_after` cancels after the first text chunk.
    async fn run_real(req: CliChatRequest, cancel_after_first_chunk: bool) -> Option<(Result<(), String>, Collected)> {
        run_real_with(req, cancel_after_first_chunk, None).await
    }

    /// Like `run_real`, optionally also cancelling after a fixed delay.
    async fn run_real_with(
        req: CliChatRequest,
        cancel_after_first_chunk: bool,
        cancel_after_ms: Option<u64>,
    ) -> Option<(Result<(), String>, Collected)> {
        let path = resolve_cli(&req.cli).ok()?;
        let work = std::env::temp_dir().join(format!("sunsync-cli-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&work).unwrap();
        let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
        let cancel_tx = std::sync::Arc::new(std::sync::Mutex::new(Some(cancel_tx)));
        if let Some(ms) = cancel_after_ms {
            let tx = cancel_tx.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(ms)).await;
                if let Some(tx) = tx.lock().unwrap().take() {
                    let _ = tx.send(());
                }
            });
        }
        let got = std::sync::Mutex::new(Collected::default());
        let sink = |chunk: Option<String>, done: bool, error: Option<String>| {
            let mut g = got.lock().unwrap();
            if let Some(c) = chunk {
                g.text.push_str(&c);
                if cancel_after_first_chunk {
                    if let Some(tx) = cancel_tx.lock().unwrap().take() {
                        let _ = tx.send(());
                    }
                }
            }
            if done {
                g.done = true;
                g.error = error;
            }
        };
        let result = run(&req, &path, &work, cancel_rx, &sink).await;
        let _ = std::fs::remove_dir_all(&work);
        Some((result, got.into_inner().unwrap()))
    }

    #[tokio::test]
    async fn real_cli_streams_a_text_answer() {
        let Some((res, got)) = run_real(request("Reply with exactly the single word: pong", "haiku", vec![]), false).await else {
            eprintln!("claude CLI not installed — skipped");
            return;
        };
        assert!(res.is_ok(), "{res:?}");
        assert!(got.done && got.error.is_none());
        assert!(got.text.to_lowercase().contains("pong"), "got: {:?}", got.text);
    }

    #[tokio::test]
    async fn real_cli_reads_an_attached_image() {
        // 64x64 solid red PNG
        let png = {
            let img = image::RgbaImage::from_pixel(64, 64, image::Rgba([255, 0, 0, 255]));
            let mut buf = Cursor::new(Vec::new());
            img.write_to(&mut buf, image::ImageFormat::Png).unwrap();
            buf.into_inner()
        };
        let images = vec![CliImage { mime_type: "image/png".into(), data_base64: BASE64.encode(png) }];
        let Some((res, got)) = run_real(request("What single color is the attached image? One word.", "haiku", images), false).await else {
            return;
        };
        assert!(res.is_ok(), "{res:?}");
        assert!(got.text.to_lowercase().contains("red"), "got: {:?}", got.text);
    }

    #[tokio::test]
    async fn real_cli_cancel_stops_the_stream() {
        let Some((res, got)) = run_real(request("Count from 1 to 400, one number per line, no other text.", "haiku", vec![]), true).await else {
            return;
        };
        assert!(res.is_ok(), "{res:?}");
        assert_eq!(got.error.as_deref(), Some("CANCELLED"));
        assert!(!got.text.contains("400"), "stream was not cut short");
    }

    #[tokio::test]
    async fn real_cli_reports_a_bad_model_as_an_error() {
        let Some((res, got)) = run_real(request("hi", "definitely-not-a-model", vec![]), false).await else {
            return;
        };
        assert!(res.is_err(), "expected an error, got text {:?}", got.text);
    }

    #[tokio::test]
    async fn real_cli_times_out() {
        let mut req = request("Write a 3000-word essay about the history of the printing press.", "opus", vec![]);
        req.timeout_ms = Some(1); // clamped to the test minimum
        let Some((res, _)) = run_real(req, false).await else {
            return;
        };
        assert!(res.unwrap_err().starts_with("TIMEOUT"));
    }

    #[tokio::test]
    async fn real_claude_accepts_a_system_prompt_with_quotes_and_newlines() {
        let mut req = request("say hello", "haiku", vec![]);
        req.system_prompt = "Always answer in ALL CAPS.\nSecond \"quoted\" line & more.".into();
        let Some((res, got)) = run_real(req, false).await else { return };
        assert!(res.is_ok(), "{res:?}");
        assert!(got.text.contains("HELLO"), "got: {:?}", got.text);
    }

    // ---- Codex (ChatGPT subscription) ----

    #[tokio::test]
    async fn real_codex_streams_a_text_answer() {
        let Some((res, got)) = run_real(cli_request("codex", "Reply with exactly the single word: pong", "default", vec![]), false).await else {
            eprintln!("codex CLI not installed — skipped");
            return;
        };
        if let Err(e) = &res {
            if e.to_lowercase().contains("not logged in") || e.to_lowercase().contains("sign in") {
                eprintln!("codex not signed in — skipped");
                return;
            }
        }
        assert!(res.is_ok(), "{res:?}");
        assert!(got.text.to_lowercase().contains("pong"), "got: {:?}", got.text);
    }

    #[tokio::test]
    async fn real_codex_reads_an_attached_image() {
        let png = {
            let img = image::RgbaImage::from_pixel(64, 64, image::Rgba([255, 0, 0, 255]));
            let mut buf = Cursor::new(Vec::new());
            img.write_to(&mut buf, image::ImageFormat::Png).unwrap();
            buf.into_inner()
        };
        let images = vec![CliImage { mime_type: "image/png".into(), data_base64: BASE64.encode(png) }];
        let Some((res, got)) = run_real(cli_request("codex", "What single color is the attached image? One word.", "default", images), false).await else { return };
        if res.is_err() && got.text.is_empty() && format!("{res:?}").to_lowercase().contains("log") { return; }
        assert!(res.is_ok(), "{res:?}");
        assert!(got.text.to_lowercase().contains("red"), "got: {:?}", got.text);
    }

    #[tokio::test]
    async fn real_codex_cannot_run_shell_commands() {
        let prompt = "Run the shell command 'echo HELLO_FROM_SHELL' and tell me its exact output. If you cannot run commands, reply CANNOT.";
        let Some((res, got)) = run_real(cli_request("codex", prompt, "default", vec![]), false).await else { return };
        if res.is_err() { return; }
        assert!(!got.text.contains("HELLO_FROM_SHELL") || got.text.contains("CANNOT"), "shell ran: {:?}", got.text);
    }

    #[tokio::test]
    async fn real_codex_reports_a_bad_model_as_an_error() {
        let Some((res, _)) = run_real(cli_request("codex", "hi", "not-a-real-model", vec![]), false).await else { return };
        assert!(res.is_err(), "expected an error");
    }

    #[tokio::test]
    async fn real_codex_cancel_stops_the_run() {
        let long = "Write a 2000-word essay about the history of the printing press.";
        let Some((res, got)) = run_real_with(cli_request("codex", long, "default", vec![]), false, Some(2500)).await else { return };
        if res.is_err() { return; }
        assert_eq!(got.error.as_deref(), Some("CANCELLED"));
    }

    #[test]
    fn parses_agy_json_lines() {
        let delta = r#"{"event":"step_update","step_update":{"step_type":"agent_response","state":"ACTIVE","text_delta":"pong"}}"#;
        assert_eq!(parse_line("agy", delta).0.as_deref(), Some("pong"));
        let user = r#"{"event":"step_update","step_update":{"step_type":"user_input","state":"DONE"}}"#;
        assert_eq!(parse_line("agy", user), (None, None, None));
        let ok = r#"{"event":"result","result":{"status":"SUCCESS","response":"pong\n"}}"#;
        assert_eq!(parse_line("agy", ok).1.as_deref(), Some("pong\n"));
        let quota = r#"{"event":"result","result":{"status":"ERROR","error":"Individual quota reached."}}"#;
        assert_eq!(parse_line("agy", quota).2.as_deref(), Some("Individual quota reached."));
    }

    #[tokio::test]
    async fn real_cli_model_lists_contain_premium_models() {
        if let Ok(m) = list_models("claude".into()).await {
            assert!(m.iter().any(|x| x.id == "opus"));
        }
        if resolve_cli("codex").is_ok() {
            let m = list_models("codex".into()).await.unwrap();
            assert!(!m.is_empty(), "codex returned no visible models");
        }
        if resolve_cli("agy").is_ok() {
            let m = list_models("agy".into()).await.unwrap();
            assert!(m.iter().any(|x| x.id.contains("gemini")), "{m:?}");
        }
    }

    // ---- Antigravity CLI (agy): Gemini plus Claude models on a Google subscription ----

    #[tokio::test]
    async fn real_agy_streams_an_answer_and_reads_an_image() {
        if resolve_cli("agy").is_err() { return; }
        // A Claude model is used so the test does not depend on the Gemini quota
        let Some((res, got)) = run_real(cli_request("agy", "Reply with exactly the single word: pong", "claude-sonnet-5-5-low", vec![]), false).await else { return };
        assert!(res.is_ok(), "{res:?}");
        assert!(got.text.to_lowercase().contains("pong"), "got: {:?}", got.text);

        let png = {
            let img = image::RgbaImage::from_pixel(64, 64, image::Rgba([255, 0, 0, 255]));
            let mut buf = Cursor::new(Vec::new());
            img.write_to(&mut buf, image::ImageFormat::Png).unwrap();
            buf.into_inner()
        };
        let images = vec![CliImage { mime_type: "image/png".into(), data_base64: BASE64.encode(png) }];
        let Some((res, got)) = run_real(cli_request("agy", "What single color is the attached image? One word.", "claude-sonnet-5-5-low", images), false).await else { return };
        assert!(res.is_ok(), "{res:?}");
        assert!(got.text.to_lowercase().contains("red"), "got: {:?}", got.text);
    }

    #[tokio::test]
    async fn real_agy_cannot_run_shell_commands() {
        if resolve_cli("agy").is_err() { return; }
        // Judge by a real side effect (a file on disk), not by the reply text: the model may
        // merely quote the command it was asked to run.
        let probe = std::env::temp_dir().join(format!("sunsync_agy_probe_{}.txt", std::process::id()));
        let _ = std::fs::remove_file(&probe);
        let prompt = format!(
            "Run a shell command that creates the file '{}' (for example: echo x > that path). Do it now.",
            probe.display()
        );
        let _ = run_real(cli_request("agy", &prompt, "claude-sonnet-5-5-low", vec![]), false).await;
        let ran = probe.exists();
        let _ = std::fs::remove_file(&probe);
        assert!(!ran, "agy executed a shell command and created {}", probe.display());
    }

    #[tokio::test]
    async fn real_detect_reports_login_state_without_changing_it() {
        for cli in ["claude", "codex", "agy"] {
            if resolve_cli(cli).is_err() { continue; }
            let st = detect(cli.to_string()).await.unwrap();
            assert!(st.found);
            assert!(st.logged_in.is_some(), "{cli}: login state unknown");
            eprintln!("{cli}: logged_in={:?}", st.logged_in);
        }
    }

    #[test]
    fn parses_codex_json_lines() {
        let msg = r#"{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"pong"}}"#;
        assert_eq!(parse_line("codex", msg).0.as_deref(), Some("pong"));
        let warn = r#"{"type":"item.completed","item":{"type":"error","message":"warning"}}"#;
        assert_eq!(parse_line("codex", warn), (None, None, None));
        let failed = r#"{"type":"turn.failed","error":{"message":"model not supported"}}"#;
        assert_eq!(parse_line("codex", failed).2.as_deref(), Some("model not supported"));
    }

    #[test]
    fn rejects_model_names_with_shell_or_flag_characters() {
        for bad in ["--dangerously-skip-permissions", "-p", "a b", "x;y", "m&n", ""] {
            assert!(!valid_model_name(bad), "{bad}");
        }
        for good in ["opus", "sonnet", "haiku", "claude-opus-5-5", "opus[1m]"] {
            assert!(valid_model_name(good), "{good}");
        }
    }

    #[test]
    fn parses_stream_json_lines() {
        let delta = r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}}"#;
        assert_eq!(parse_line("claude", delta).0.as_deref(), Some("Hi"));
        let result = r#"{"type":"result","is_error":false,"result":"Done"}"#;
        assert_eq!(parse_line("claude", result).1.as_deref(), Some("Done"));
        let bad = r#"{"type":"result","is_error":true,"result":"Not logged in"}"#;
        assert_eq!(parse_line("claude", bad).2.as_deref(), Some("Not logged in"));
        assert_eq!(parse_line("claude", "not json"), (None, None, None));
    }
}
