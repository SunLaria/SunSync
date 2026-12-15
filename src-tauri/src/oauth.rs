use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chrono::Utc;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tiny_http::{Header, Response, Server};
use url::Url;

use crate::constants::{OAUTH_CALLBACK_TIMEOUT_SECS, OAUTH_HTTP_TIMEOUT_SECS};
use crate::secrets;

const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL: &str = "https://www.googleapis.com/oauth2/v2/userinfo";
const OAUTH_SCOPES: &str =
    "openid email profile https://www.googleapis.com/auth/generative-language.retriever https://www.googleapis.com/auth/cloud-platform";

pub const SECRET_GOOGLE_ACCESS_TOKEN: &str = "google_oauth_access_token";
pub const SECRET_GOOGLE_REFRESH_TOKEN: &str = "google_oauth_refresh_token";
pub const SECRET_GOOGLE_EXPIRES_AT: &str = "google_oauth_expires_at";
pub const SECRET_GOOGLE_EMAIL: &str = "google_oauth_email";
pub const SECRET_GOOGLE_CLIENT_SECRET: &str = "google_oauth_client_secret";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleAuthStatus {
    pub signed_in: bool,
    pub email: Option<String>,
    pub expires_at: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: Option<i64>,
    refresh_token: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UserInfoResponse {
    email: Option<String>,
}

fn generate_pkce_pair() -> (String, String) {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let verifier = URL_SAFE_NO_PAD.encode(bytes);
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    let challenge = URL_SAFE_NO_PAD.encode(hasher.finalize());
    (verifier, challenge)
}

fn generate_state() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// Registers a loopback OAuth callback server under `provider_key`, immediately unblocking
/// any previous orphaned listener for that provider (single-flight cancellation).
fn register_oauth_server(
    registry: &Mutex<HashMap<String, Arc<Server>>>,
    provider_key: &str,
    server: Arc<Server>,
) {
    let mut map = registry.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(prev) = map.insert(provider_key.to_string(), server) {
        prev.unblock();
    }
}

fn unregister_oauth_server(
    registry: &Mutex<HashMap<String, Arc<Server>>>,
    provider_key: &str,
    server: &Arc<Server>,
) {
    let mut map = registry.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(curr) = map.get(provider_key) {
        if Arc::ptr_eq(curr, server) {
            map.remove(provider_key);
        }
    }
}

/// Runs a complete native Desktop Google OAuth 2.0 PKCE flow using an ephemeral
/// `http://127.0.0.1:<port>/callback` loopback server and opens the user's system browser.
pub async fn start_google_oauth_flow(
    http: &reqwest::Client,
    active_servers: &Mutex<HashMap<String, Arc<Server>>>,
    client_id: String,
    client_secret: Option<String>,
    open_browser: impl FnOnce(&str) -> Result<(), String>,
) -> Result<GoogleAuthStatus, String> {
    if client_id.trim().is_empty() {
        return Err("Google OAuth Client ID is required".to_string());
    }

    match client_secret.as_deref().map(str::trim) {
        Some(cs) if !cs.is_empty() => {
            secrets::set_secret(SECRET_GOOGLE_CLIENT_SECRET, cs)?;
        }
        _ => {
            let _ = secrets::delete_secret(SECRET_GOOGLE_CLIENT_SECRET);
        }
    }

    // Bind an ephemeral loopback port on 127.0.0.1
    let server = Arc::new(
        Server::http("127.0.0.1:0")
            .map_err(|e| format!("Failed to start local OAuth callback server: {e}"))?,
    );
    register_oauth_server(active_servers, "google", server.clone());
    let port = server
        .server_addr()
        .to_ip()
        .ok_or("Failed to resolve callback server port")?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");

    let (code_verifier, code_challenge) = generate_pkce_pair();
    let state = generate_state();

    let mut auth_url =
        Url::parse(GOOGLE_AUTH_URL).map_err(|e| format!("Invalid auth URL: {e}"))?;
    auth_url
        .query_pairs_mut()
        .append_pair("client_id", client_id.trim())
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", OAUTH_SCOPES)
        .append_pair("code_challenge", &code_challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", &state)
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent");

    if let Err(e) = open_browser(auth_url.as_str()) {
        unregister_oauth_server(active_servers, "google", &server);
        return Err(e);
    }

    // Wait up to 3 minutes for the loopback redirect in a blocking thread
    let expected_state = state.clone();
    let server_for_task = server.clone();
    let wait_res = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let deadline = std::time::Instant::now() + Duration::from_secs(OAUTH_CALLBACK_TIMEOUT_SECS);
        loop {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                return Err("Google sign-in timed out after 3 minutes".to_string());
            }
            match server_for_task.recv_timeout(remaining.min(Duration::from_secs(2))) {
                Ok(Some(req)) => {
                    let full_url = format!("http://127.0.0.1:{port}{}", req.url());
                    let Ok(parsed) = Url::parse(&full_url) else {
                        let _ = req.respond(Response::from_string("Bad Request").with_status_code(400));
                        continue;
                    };
                    if parsed.path() != "/callback" {
                        let _ = req.respond(Response::from_string("Not Found").with_status_code(404));
                        continue;
                    }

                    let mut code_opt = None;
                    let mut state_opt = None;
                    let mut err_opt = None;
                    for (k, v) in parsed.query_pairs() {
                        match k.as_ref() {
                            "code" => code_opt = Some(v.to_string()),
                            "state" => state_opt = Some(v.to_string()),
                            "error" => err_opt = Some(v.to_string()),
                            _ => {}
                        }
                    }

                    // Always validate CSRF state before accepting either error or code
                    if state_opt.as_deref() != Some(expected_state.as_str()) {
                        let _ = req.respond(Response::from_string("Invalid OAuth state").with_status_code(400));
                        continue;
                    }

                    let content_type = Header::from_bytes(
                        &b"Content-Type"[..],
                        &b"text/html; charset=utf-8"[..],
                    )
                    .unwrap();

                    if let Some(err) = err_opt {
                        let safe_err = escape_html(&err);
                        let html = format!(
                            "<html><body style='font-family:Segoe UI,sans-serif;background:#0d0f14;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='text-align:center'><h2>Sign-in cancelled</h2><p>{safe_err}</p><p>You can close this tab.</p></div></body></html>"
                        );
                        let _ = req.respond(Response::from_string(html).with_header(content_type));
                        return Err(format!("Google OAuth error: {err}"));
                    }

                    if let Some(code) = code_opt {
                        let html = "<html><body style='font-family:Segoe UI,sans-serif;background:#0d0f14;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='text-align:center;padding:32px;border-radius:16px;background:#161922;border:1px solid #2a2f3d'><h2 style='color:#818cf8;margin-bottom:8px'>Connected to SunSync ✓</h2><p style='color:#cbd5e1'>You can close this browser tab and return to SunSync.</p></div></body></html>";
                        let _ = req.respond(Response::from_string(html).with_header(content_type));
                        return Ok(code);
                    }

                    let _ = req.respond(Response::from_string("Missing code").with_status_code(400));
                }
                Ok(None) => continue,
                Err(e) => return Err(format!("OAuth loopback listener error: {e}")),
            }
        }
    })
    .await
    .map_err(|e| format!("OAuth task join error: {e}"));
    unregister_oauth_server(active_servers, "google", &server);
    let auth_code = wait_res??;

    // Exchange authorization code for access + refresh tokens
    let mut form = vec![
        ("code", auth_code),
        ("client_id", client_id.trim().to_string()),
        ("redirect_uri", redirect_uri),
        ("code_verifier", code_verifier),
        ("grant_type", "authorization_code".to_string()),
    ];
    if let Some(cs) = client_secret.filter(|s| !s.trim().is_empty()) {
        form.push(("client_secret", cs.trim().to_string()));
    }

    let token_res = http
        .post(GOOGLE_TOKEN_URL)
        .timeout(Duration::from_secs(15))
        .form(&form)
        .send()
        .await
        .map_err(|e| format!("Token exchange network error: {e}"))?;

    if !token_res.status().is_success() {
        let body = token_res.text().await.unwrap_or_default();
        return Err(format!("Google token exchange failed: {body}"));
    }

    let tokens: TokenResponse = token_res
        .json()
        .await
        .map_err(|e| format!("Invalid token JSON: {e}"))?;

    let expires_at = Utc::now().timestamp() + tokens.expires_in.unwrap_or(3600) - 60;
    secrets::set_secret(SECRET_GOOGLE_ACCESS_TOKEN, &tokens.access_token)?;
    secrets::set_secret(SECRET_GOOGLE_EXPIRES_AT, &expires_at.to_string())?;
    if let Some(ref refresh) = tokens.refresh_token {
        secrets::set_secret(SECRET_GOOGLE_REFRESH_TOKEN, refresh)?;
    }

    // Fetch email for display
    let email = match http
        .get(GOOGLE_USERINFO_URL)
        .timeout(Duration::from_secs(10))
        .bearer_auth(&tokens.access_token)
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp
            .json::<UserInfoResponse>()
            .await
            .ok()
            .and_then(|u| u.email),
        _ => None,
    };

    if let Some(ref em) = email {
        let _ = secrets::set_secret(SECRET_GOOGLE_EMAIL, em);
    }

    Ok(GoogleAuthStatus {
        signed_in: true,
        email,
        expires_at: Some(expires_at),
    })
}

/// Returns a valid Google OAuth access token, transparently refreshing via the stored
/// refresh token if expired or near expiry.
pub async fn get_valid_google_access_token(
    http: &reqwest::Client,
    client_id: &str,
    refresh_lock: &tokio::sync::Mutex<()>,
) -> Result<String, String> {
    let now = Utc::now().timestamp();
    let expires_at = secrets::get_secret(SECRET_GOOGLE_EXPIRES_AT)?
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(0);

    if expires_at > now + 30 {
        if let Some(token) = secrets::get_secret(SECRET_GOOGLE_ACCESS_TOKEN)? {
            if !token.is_empty() {
                return Ok(token);
            }
        }
    }

    // Serialize concurrent refresh attempts and re-check once lock is acquired
    let _guard = refresh_lock.lock().await;
    let now = Utc::now().timestamp();
    let expires_at = secrets::get_secret(SECRET_GOOGLE_EXPIRES_AT)?
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(0);
    if expires_at > now + 30 {
        if let Some(token) = secrets::get_secret(SECRET_GOOGLE_ACCESS_TOKEN)? {
            if !token.is_empty() {
                return Ok(token);
            }
        }
    }

    let refresh_token = secrets::get_secret(SECRET_GOOGLE_REFRESH_TOKEN)?
        .ok_or("Google session expired. Please sign in with Google again.")?;

    let mut form = vec![
        ("client_id", client_id.trim().to_string()),
        ("refresh_token", refresh_token),
        ("grant_type", "refresh_token".to_string()),
    ];
    if let Ok(Some(cs)) = secrets::get_secret(SECRET_GOOGLE_CLIENT_SECRET) {
        if !cs.trim().is_empty() {
            form.push(("client_secret", cs));
        }
    }

    let res = http
        .post(GOOGLE_TOKEN_URL)
        .timeout(Duration::from_secs(15))
        .form(&form)
        .send()
        .await
        .map_err(|e| format!("Failed to refresh Google OAuth token: {e}"))?;

    if !res.status().is_success() {
        let body = res.text().await.unwrap_or_default();
        return Err(format!("Google token refresh failed: {body}"));
    }

    let tokens: TokenResponse = res
        .json()
        .await
        .map_err(|e| format!("Invalid refresh JSON: {e}"))?;

    let new_expires = Utc::now().timestamp() + tokens.expires_in.unwrap_or(3600) - 60;
    secrets::set_secret(SECRET_GOOGLE_ACCESS_TOKEN, &tokens.access_token)?;
    secrets::set_secret(SECRET_GOOGLE_EXPIRES_AT, &new_expires.to_string())?;
    if let Some(ref rotated_refresh) = tokens.refresh_token {
        if !rotated_refresh.is_empty() {
            let _ = secrets::set_secret(SECRET_GOOGLE_REFRESH_TOKEN, rotated_refresh);
        }
    }
    Ok(tokens.access_token)
}

pub fn get_google_auth_status() -> GoogleAuthStatus {
    let has_access = secrets::has_secret(SECRET_GOOGLE_ACCESS_TOKEN);
    let has_refresh = secrets::has_secret(SECRET_GOOGLE_REFRESH_TOKEN);
    let email = secrets::get_secret(SECRET_GOOGLE_EMAIL).ok().flatten();
    let expires_at = secrets::get_secret(SECRET_GOOGLE_EXPIRES_AT)
        .ok()
        .flatten()
        .and_then(|s| s.parse::<i64>().ok());

    GoogleAuthStatus {
        signed_in: has_access || has_refresh,
        email,
        expires_at,
    }
}

pub fn sign_out_google() -> Result<(), String> {
    let _ = secrets::delete_secret(SECRET_GOOGLE_ACCESS_TOKEN);
    let _ = secrets::delete_secret(SECRET_GOOGLE_REFRESH_TOKEN);
    let _ = secrets::delete_secret(SECRET_GOOGLE_EXPIRES_AT);
    let _ = secrets::delete_secret(SECRET_GOOGLE_EMAIL);
    Ok(())
}

#[derive(Debug, Deserialize)]
struct OpenRouterKeyExchangeResponse {
    key: String,
}

/// Native 1-Click OpenRouter OAuth PKCE flow (Sign in with Google / GitHub at $0 cost to developer):
/// Opens https://openrouter.ai/auth with a localhost loopback callback, exchanges the returned code
/// for the user's own personal OpenRouter API key, and stores it in Windows Credential Manager.
pub async fn start_openrouter_oauth_flow<F>(
    http: &reqwest::Client,
    active_servers: &Mutex<HashMap<String, Arc<Server>>>,
    open_browser: F,
) -> Result<bool, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    let server = Arc::new(
        Server::http("127.0.0.1:0")
            .map_err(|e| format!("Failed to start local OAuth callback server: {e}"))?,
    );
    register_oauth_server(active_servers, "openrouter", server.clone());
    let port = server
        .server_addr()
        .to_ip()
        .ok_or("Failed to resolve callback server port")?
        .port();
    let nonce = generate_state();
    let expected_path = format!("/callback/{nonce}");
    let callback_url = format!("http://127.0.0.1:{port}{expected_path}");

    let (code_verifier, code_challenge) = generate_pkce_pair();

    let mut auth_url = Url::parse("https://openrouter.ai/auth")
        .map_err(|e| format!("Invalid OpenRouter auth URL: {e}"))?;
    auth_url
        .query_pairs_mut()
        .append_pair("callback_url", &callback_url)
        .append_pair("code_challenge", &code_challenge)
        .append_pair("code_challenge_method", "S256");

    if let Err(e) = open_browser(auth_url.as_str()) {
        unregister_oauth_server(active_servers, "openrouter", &server);
        return Err(e);
    }

    let server_for_task = server.clone();
    let wait_res = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let deadline = std::time::Instant::now() + Duration::from_secs(OAUTH_CALLBACK_TIMEOUT_SECS);
        loop {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                return Err("OpenRouter sign-in timed out after 3 minutes".to_string());
            }
            match server_for_task.recv_timeout(remaining.min(Duration::from_secs(2))) {
                Ok(Some(req)) => {
                    let full_url = format!("http://127.0.0.1:{port}{}", req.url());
                    let Ok(parsed) = Url::parse(&full_url) else {
                        let _ = req.respond(Response::from_string("Bad Request").with_status_code(400));
                        continue;
                    };
                    if parsed.path() != expected_path {
                        let _ = req.respond(Response::from_string("Not Found").with_status_code(404));
                        continue;
                    }

                    let mut code_opt = None;
                    let mut err_opt = None;
                    for (k, v) in parsed.query_pairs() {
                        match k.as_ref() {
                            "code" => code_opt = Some(v.to_string()),
                            "error" => err_opt = Some(v.to_string()),
                            _ => {}
                        }
                    }

                    let content_type = Header::from_bytes(
                        &b"Content-Type"[..],
                        &b"text/html; charset=utf-8"[..],
                    )
                    .unwrap();

                    if let Some(err) = err_opt {
                        let safe_err = escape_html(&err);
                        let html = format!(
                            "<html><body style='font-family:Segoe UI,sans-serif;background:#0b0f1c;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='text-align:center'><h2>Sign-in cancelled</h2><p>{safe_err}</p><p>You can close this tab.</p></div></body></html>"
                        );
                        let _ = req.respond(Response::from_string(html).with_header(content_type));
                        return Err(format!("OpenRouter OAuth error: {err}"));
                    }

                    if let Some(code) = code_opt {
                        let html = "<html><body style='font-family:Segoe UI,sans-serif;background:#0b0f1c;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='text-align:center;padding:32px;border-radius:16px;background:#131a2d;border:1px solid #26314d'><h2 style='color:#38bdf8;margin-bottom:8px'>Connected to SunSync ✓</h2><p style='color:#cbd5e1'>You can close this browser tab and return to SunSync.</p></div></body></html>";
                        let _ = req.respond(Response::from_string(html).with_header(content_type));
                        return Ok(code);
                    }

                    let _ = req.respond(Response::from_string("Missing code").with_status_code(400));
                }
                Ok(None) => continue,
                Err(e) => return Err(format!("OAuth loopback listener error: {e}")),
            }
        }
    })
    .await
    .map_err(|e| format!("OAuth task error: {e}"));
    unregister_oauth_server(active_servers, "openrouter", &server);
    let auth_code = wait_res??;

    // Exchange authorization code for the user's personal OpenRouter API key
    let res = http
        .post("https://openrouter.ai/api/v1/auth/keys")
        .timeout(Duration::from_secs(OAUTH_HTTP_TIMEOUT_SECS))
        .json(&serde_json::json!({
            "code": auth_code,
            "code_verifier": code_verifier,
            "code_challenge_method": "S256"
        }))
        .send()
        .await
        .map_err(|e| format!("Failed exchanging OpenRouter auth code: {e}"))?;

    if !res.status().is_success() {
        let body = res.text().await.unwrap_or_default();
        return Err(format!("OpenRouter key exchange failed: {body}"));
    }

    let exchanged: OpenRouterKeyExchangeResponse = res
        .json()
        .await
        .map_err(|e| format!("Invalid OpenRouter key exchange JSON: {e}"))?;

    if exchanged.key.trim().is_empty() {
        return Err("OpenRouter returned an empty API key".to_string());
    }

    secrets::set_secret("openrouter_api_key", exchanged.key.trim())?;
    Ok(true)
}
