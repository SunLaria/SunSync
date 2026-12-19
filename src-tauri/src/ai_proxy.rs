use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::IpAddr;
use std::str::FromStr;
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

use crate::constants::{
    approved_hosts_for_secret, GOOGLE_OAUTH_APPROVED_HOSTS, PROXY_DEFAULT_SIMPLE_TIMEOUT_MS,
    PROXY_DEFAULT_STREAM_TTFB_MS, PROXY_MAX_SIMPLE_RESPONSE_BYTES,
    PROXY_STREAM_IDLE_TIMEOUT_SECS,
};
use crate::diagnostics;
use crate::oauth;
use crate::secrets;
use crate::state::AppState;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyRequest {
    pub request_id: String,
    pub method: String,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub body: Option<String>,
    /// Optional Google OAuth Client ID if the request uses `{{GOOGLE_OAUTH_TOKEN}}`.
    pub google_oauth_client_id: Option<String>,
    /// Optional timeout in milliseconds (prevents hanging on overloaded models during probes).
    pub timeout_ms: Option<u64>,
    /// Longest silence allowed between stream chunks, for models that think for a long time.
    pub idle_timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxySimpleResponse {
    pub status: u16,
    pub body: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamChunkEvent {
    pub request_id: String,
    pub chunk: Option<String>,
    pub done: bool,
    pub status: Option<u16>,
    pub error: Option<String>,
}

/// Extracts all `{{SECRET:<key>}}` names referenced inside a string without resolving them.
pub fn extract_secret_placeholders(input: &str) -> Vec<String> {
    let mut keys = Vec::new();
    let mut cursor = 0;
    while let Some(rel_start) = input[cursor..].find("{{SECRET:") {
        let start = cursor + rel_start + 9;
        let Some(rel_end) = input[start..].find("}}") else {
            break;
        };
        keys.push(input[start..start + rel_end].to_string());
        cursor = start + rel_end + 2;
    }
    keys
}

/// True only for loopback (`127.0.0.0/8`, `::1`) or RFC1918 private LAN IPs (`10/8`, `172.16/12`, `192.168/16`).
/// Explicitly rejects cloud metadata (`169.254.169.254`), link-local, multicast, and unspecified (`0.0.0.0`).
fn is_allowed_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            if v4.is_loopback() {
                return true;
            }
            if v4.is_link_local() || v4.is_unspecified() || v4.is_multicast() || v4.is_broadcast() {
                return false;
            }
            v4.is_private()
        }
        IpAddr::V6(v6) => v6.is_loopback(),
    }
}

/// Validates destination URL, HTTP method, and strict provider-to-host authorization BEFORE
/// any credential is read from Windows Credential Manager or substituted into headers/URL.
pub fn authorize_proxy_request(
    method_str: &str,
    raw_url_template: &str,
    headers: &HashMap<String, String>,
) -> Result<reqwest::Method, String> {
    let method_upper = method_str.trim().to_ascii_uppercase();
    if method_upper != "GET" && method_upper != "POST" {
        return Err(format!("HTTP method '{method_upper}' is not allowed in AI proxy"));
    }
    let method = reqwest::Method::from_str(&method_upper)
        .map_err(|e| format!("Invalid HTTP method: {e}"))?;

    // Inspect destination host using a safe placeholder-stripped copy before touching Credential Manager
    let url_for_parse = raw_url_template
        .replace("{{GOOGLE_OAUTH_TOKEN}}", "placeholder")
        .replace("{{SECRET:", "placeholder_")
        .replace("}}", "");
    let parsed = url::Url::parse(&url_for_parse).map_err(|e| format!("Invalid URL: {e}"))?;

    let host = parsed
        .host_str()
        .ok_or_else(|| "URL must contain a valid host".to_string())?
        .to_ascii_lowercase();

    // Collect every credential placeholder referenced in URL or headers
    let mut secret_keys = extract_secret_placeholders(raw_url_template);
    let mut uses_google_oauth = raw_url_template.contains("{{GOOGLE_OAUTH_TOKEN}}");
    for v in headers.values() {
        secret_keys.extend(extract_secret_placeholders(v));
        if v.contains("{{GOOGLE_OAUTH_TOKEN}}") {
            uses_google_oauth = true;
        }
    }

    let has_credentials = !secret_keys.is_empty() || uses_google_oauth;

    match parsed.scheme() {
        "https" => {
            // Never allow HTTPS requests to cloud metadata or link-local IPs
            let host_unwrapped = host.trim_start_matches('[').trim_end_matches(']');
            if let Ok(ip) = host_unwrapped.parse::<IpAddr>() {
                if !is_allowed_local_ip(ip) && matches!(ip, IpAddr::V4(v4) if v4.is_link_local() || v4.is_unspecified()) {
                    return Err("Destination IP address is blocked".to_string());
                }
            }
        }
        "http" => {
            if has_credentials {
                return Err(
                    "Credentials cannot be transmitted over unencrypted HTTP".to_string(),
                );
            }
            let host_unwrapped = host.trim_start_matches('[').trim_end_matches(']');
            let allowed_local = if host_unwrapped == "localhost" {
                true
            } else if let Ok(ip) = host_unwrapped.parse::<IpAddr>() {
                is_allowed_local_ip(ip)
            } else {
                false
            };
            if !allowed_local {
                return Err(
                    "Plain HTTP is restricted to localhost or private LAN IP literals (e.g. Ollama / LM Studio)"
                        .to_string(),
                );
            }
        }
        other => return Err(format!("Unsupported URL scheme '{other}'")),
    }

    // Strict provider-to-host binding for every secret key
    for key in &secret_keys {
        let Some(allowed_hosts) = approved_hosts_for_secret(key) else {
            return Err(format!(
                "Secret key '{key}' is not permitted in AI proxy requests"
            ));
        };
        if !allowed_hosts.iter().any(|h| h.eq_ignore_ascii_case(&host)) {
            diagnostics::record(
                "warn",
                "security.ai_proxy",
                format!("Blocked unauthorized secret '{key}' forwarding to host '{host}'"),
            );
            return Err(format!(
                "Credential '{key}' cannot be sent to host '{host}'"
            ));
        }
    }

    if uses_google_oauth
        && !GOOGLE_OAUTH_APPROVED_HOSTS
            .iter()
            .any(|h| h.eq_ignore_ascii_case(&host))
    {
        diagnostics::record(
            "warn",
            "security.ai_proxy",
            format!("Blocked Google OAuth token forwarding to unauthorized host '{host}'"),
        );
        return Err(format!(
            "Google OAuth token cannot be sent to host '{host}'"
        ));
    }

    Ok(method)
}

async fn resolve_placeholders(
    state: &AppState,
    input: &str,
    google_client_id: Option<&str>,
) -> Result<String, String> {
    let mut out = secrets::resolve_secret_placeholders(input)?;
    if out.contains("{{GOOGLE_OAUTH_TOKEN}}") {
        let cid = google_client_id.unwrap_or_default();
        let token =
            oauth::get_valid_google_access_token(&state.http_client, cid, &state.oauth_refresh_lock)
                .await?;
        out = out.replace("{{GOOGLE_OAUTH_TOKEN}}", &token);
    }
    Ok(out)
}

async fn build_request(
    state: &AppState,
    req: &ProxyRequest,
) -> Result<reqwest::RequestBuilder, String> {
    let method = authorize_proxy_request(&req.method, &req.url, &req.headers)?;

    let resolved_url =
        resolve_placeholders(state, &req.url, req.google_oauth_client_id.as_deref()).await?;

    let mut headers = HeaderMap::new();
    for (k, v) in &req.headers {
        let resolved_v =
            resolve_placeholders(state, v, req.google_oauth_client_id.as_deref()).await?;
        let name =
            HeaderName::from_str(k).map_err(|e| format!("Invalid header name '{k}': {e}"))?;
        let val = HeaderValue::from_str(&resolved_v)
            .map_err(|e| format!("Invalid header value for '{k}': {e}"))?;
        headers.insert(name, val);
    }

    let mut builder = state
        .http_client
        .request(method, &resolved_url)
        .headers(headers);
    if let Some(ref body) = req.body {
        builder = builder.body(body.clone());
    }
    Ok(builder)
}

/// Performs a CORS-free non-streaming HTTP request (used for Topic Routing, model lists, tests).
pub async fn execute_simple_request(
    state: &AppState,
    req: ProxyRequest,
) -> Result<ProxySimpleResponse, String> {
    let timeout =
        std::time::Duration::from_millis(req.timeout_ms.unwrap_or(PROXY_DEFAULT_SIMPLE_TIMEOUT_MS));
    let builder = build_request(state, &req).await?.timeout(timeout);
    let resp = builder.send().await.map_err(|e| {
        if e.is_timeout() {
            "TIMEOUT: Request timed out".to_string()
        } else {
            format!("Network request failed: {e}")
        }
    })?;
    let status = resp.status().as_u16();
    if resp.status().is_redirection() {
        return Err(format!(
            "Upstream returned redirect HTTP {status} (blocked for credential safety)"
        ));
    }
    let bytes = tokio::time::timeout(timeout, resp.bytes())
        .await
        .map_err(|_| "TIMEOUT: Reading response body timed out".to_string())?
        .map_err(|e| format!("Failed reading response body: {e}"))?;
    if bytes.len() > PROXY_MAX_SIMPLE_RESPONSE_BYTES {
        return Err("Upstream response exceeded maximum allowed size".to_string());
    }
    let body = String::from_utf8_lossy(&bytes).to_string();
    Ok(ProxySimpleResponse { status, body })
}

/// Performs a CORS-free streaming HTTP request, emitting UTF-8 text chunks via `ai-stream-chunk`.
pub async fn execute_streaming_request(
    app: AppHandle,
    state: &AppState,
    req: ProxyRequest,
) -> Result<(), String> {
    let request_id = req.request_id.clone();
    let builder = build_request(state, &req).await?;

    let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
    {
        let mut cancels = state.stream_cancels.lock().map_err(|e| e.to_string())?;
        cancels.insert(request_id.clone(), cancel_tx);
    }

    let ttfb_timeout =
        std::time::Duration::from_millis(req.timeout_ms.unwrap_or(PROXY_DEFAULT_STREAM_TTFB_MS));
    let resp = tokio::select! {
        _ = &mut cancel_rx => {
            cleanup_cancel(state, &request_id);
            let _ = app.emit("ai-stream-chunk", StreamChunkEvent {
                request_id,
                chunk: None,
                done: true,
                status: None,
                error: Some("CANCELLED".to_string()),
            });
            return Ok(());
        }
        res = tokio::time::timeout(ttfb_timeout, builder.send()) => {
            match res {
                Ok(Ok(r)) => r,
                Ok(Err(e)) => {
                    cleanup_cancel(state, &request_id);
                    diagnostics::record("warn", "ai_proxy", format!("Stream network error: {e}"));
                    let _ = app.emit(
                        "ai-stream-chunk",
                        StreamChunkEvent {
                            request_id,
                            chunk: None,
                            done: true,
                            status: None,
                            error: Some(format!("Network error: {e}")),
                        },
                    );
                    return Err(format!("Network error: {e}"));
                }
                Err(_) => {
                    cleanup_cancel(state, &request_id);
                    diagnostics::record("warn", "ai_proxy", "Stream TTFB timeout");
                    let _ = app.emit(
                        "ai-stream-chunk",
                        StreamChunkEvent {
                            request_id,
                            chunk: None,
                            done: true,
                            status: None,
                            error: Some("TIMEOUT: AI provider took too long to respond".to_string()),
                        },
                    );
                    return Ok(());
                }
            }
        }
    };

    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        let err_body = tokio::select! {
            _ = &mut cancel_rx => {
                cleanup_cancel(state, &request_id);
                let _ = app.emit("ai-stream-chunk", StreamChunkEvent {
                    request_id,
                    chunk: None,
                    done: true,
                    status: Some(status),
                    error: Some("CANCELLED".to_string()),
                });
                return Ok(());
            }
            body = tokio::time::timeout(std::time::Duration::from_secs(10), resp.text()) => {
                body.ok().and_then(|r| r.ok()).unwrap_or_default()
            }
        };
        cleanup_cancel(state, &request_id);
        let _ = app.emit(
            "ai-stream-chunk",
            StreamChunkEvent {
                request_id,
                chunk: None,
                done: true,
                status: Some(status),
                error: Some(format!("HTTP {status}: {err_body}")),
            },
        );
        return Ok(());
    }

    let mut stream = resp.bytes_stream();
    let mut pending_bytes: Vec<u8> = Vec::new();
    let chunk_idle_timeout = std::time::Duration::from_millis(
        req.idle_timeout_ms
            .unwrap_or(PROXY_STREAM_IDLE_TIMEOUT_SECS * 1000)
            .min(300_000),
    );

    loop {
        tokio::select! {
            _ = &mut cancel_rx => {
                let _ = app.emit("ai-stream-chunk", StreamChunkEvent {
                    request_id: request_id.clone(),
                    chunk: None,
                    done: true,
                    status: Some(status),
                    error: Some("CANCELLED".to_string()),
                });
                break;
            }
            timed_next = tokio::time::timeout(chunk_idle_timeout, stream.next()) => {
                let next = match timed_next {
                    Ok(item) => item,
                    Err(_) => {
                        let _ = app.emit("ai-stream-chunk", StreamChunkEvent {
                            request_id: request_id.clone(),
                            chunk: None,
                            done: true,
                            status: Some(status),
                            error: Some("TIMEOUT: Stream stalled".to_string()),
                        });
                        break;
                    }
                };
                match next {
                    Some(Ok(bytes)) => {
                        pending_bytes.extend_from_slice(&bytes);
                        let mut emitted = String::new();
                        loop {
                            match std::str::from_utf8(&pending_bytes) {
                                Ok(valid) => {
                                    emitted.push_str(valid);
                                    pending_bytes.clear();
                                    break;
                                }
                                Err(err) => {
                                    let valid_up_to = err.valid_up_to();
                                    if valid_up_to > 0 {
                                        if let Ok(prefix) = std::str::from_utf8(&pending_bytes[..valid_up_to]) {
                                            emitted.push_str(prefix);
                                        }
                                        pending_bytes.drain(..valid_up_to);
                                    }
                                    if let Some(invalid_len) = err.error_len() {
                                        emitted.push('\u{FFFD}');
                                        pending_bytes.drain(..invalid_len);
                                    } else {
                                        break;
                                    }
                                }
                            }
                        }
                        if !emitted.is_empty() {
                            let _ = app.emit("ai-stream-chunk", StreamChunkEvent {
                                request_id: request_id.clone(),
                                chunk: Some(emitted),
                                done: false,
                                status: Some(status),
                                error: None,
                            });
                        }
                    }
                    Some(Err(e)) => {
                        let _ = app.emit("ai-stream-chunk", StreamChunkEvent {
                            request_id: request_id.clone(),
                            chunk: None,
                            done: true,
                            status: Some(status),
                            error: Some(format!("Stream read error: {e}")),
                        });
                        break;
                    }
                    None => {
                        if !pending_bytes.is_empty() {
                            let tail = String::from_utf8_lossy(&pending_bytes).to_string();
                            let _ = app.emit("ai-stream-chunk", StreamChunkEvent {
                                request_id: request_id.clone(),
                                chunk: Some(tail),
                                done: false,
                                status: Some(status),
                                error: None,
                            });
                        }
                        let _ = app.emit("ai-stream-chunk", StreamChunkEvent {
                            request_id: request_id.clone(),
                            chunk: None,
                            done: true,
                            status: Some(status),
                            error: None,
                        });
                        break;
                    }
                }
            }
        }
    }

    cleanup_cancel(state, &request_id);
    Ok(())
}

pub fn cancel_stream(state: &AppState, request_id: &str) {
    if let Ok(mut cancels) = state.stream_cancels.lock() {
        if let Some(tx) = cancels.remove(request_id) {
            let _ = tx.send(());
        }
    }
}

fn cleanup_cancel(state: &AppState, request_id: &str) {
    if let Ok(mut cancels) = state.stream_cancels.lock() {
        cancels.remove(request_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_legitimate_provider_destinations() {
        let mut h = HashMap::new();
        h.insert("Authorization".into(), "Bearer {{SECRET:openai_api_key}}".into());
        assert!(authorize_proxy_request("POST", "https://api.openai.com/v1/chat/completions", &h).is_ok());

        let empty = HashMap::new();
        assert!(authorize_proxy_request(
            "POST",
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:streamGenerateContent?key={{SECRET:gemini_api_key}}",
            &empty
        ).is_ok());

        assert!(authorize_proxy_request("GET", "http://127.0.0.1:11434/api/tags", &empty).is_ok());
        assert!(authorize_proxy_request("POST", "http://192.168.1.25:1234/v1/chat/completions", &empty).is_ok());
    }

    #[test]
    fn blocks_cross_provider_and_malicious_credential_forwarding() {
        let mut h = HashMap::new();
        h.insert("Authorization".into(), "Bearer {{SECRET:openai_api_key}}".into());
        // Cannot send OpenAI key to Anthropic or attacker host
        assert!(authorize_proxy_request("POST", "https://api.anthropic.com/v1/messages", &h).is_err());
        assert!(authorize_proxy_request("POST", "https://evil.example.com/steal", &h).is_err());
        // Cannot send credentials over plain HTTP even to localhost
        assert!(authorize_proxy_request("POST", "http://127.0.0.1:11434/v1/chat", &h).is_err());

        // Cannot exfiltrate OAuth refresh token
        let mut h2 = HashMap::new();
        h2.insert("X-Leak".into(), "{{SECRET:google_oauth_refresh_token}}".into());
        assert!(authorize_proxy_request("POST", "https://generativelanguage.googleapis.com/v1beta/models", &h2).is_err());
    }

    #[test]
    fn blocks_spoofed_private_hostnames_cloud_metadata_and_bad_methods() {
        let empty = HashMap::new();
        // Hostname prefix spoofing attack
        assert!(authorize_proxy_request("GET", "http://192.168.evil.com/api", &empty).is_err());
        assert!(authorize_proxy_request("GET", "http://10.evil.com/api", &empty).is_err());
        // AWS/GCP/Azure link-local metadata endpoint
        assert!(authorize_proxy_request("GET", "http://169.254.169.254/latest/meta-data/", &empty).is_err());
        // Non-GET/POST methods blocked
        assert!(authorize_proxy_request("DELETE", "https://api.openai.com/v1/models", &empty).is_err());
        assert!(authorize_proxy_request("PUT", "http://127.0.0.1:11434/api/tags", &empty).is_err());
    }
}
