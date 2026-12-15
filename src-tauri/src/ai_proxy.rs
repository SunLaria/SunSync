use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::str::FromStr;
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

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

async fn resolve_placeholders(
    state: &AppState,
    input: &str,
    google_client_id: Option<&str>,
) -> Result<String, String> {
    let mut out = secrets::resolve_secret_placeholders(input)?;
    if out.contains("{{GOOGLE_OAUTH_TOKEN}}") {
        let cid = google_client_id.unwrap_or_default();
        let token = oauth::get_valid_google_access_token(&state.http_client, cid).await?;
        out = out.replace("{{GOOGLE_OAUTH_TOKEN}}", &token);
    }
    Ok(out)
}

async fn build_request(
    state: &AppState,
    req: &ProxyRequest,
) -> Result<reqwest::RequestBuilder, String> {
    let resolved_url =
        resolve_placeholders(state, &req.url, req.google_oauth_client_id.as_deref()).await?;

    let method = reqwest::Method::from_str(&req.method.to_uppercase())
        .map_err(|e| format!("Invalid HTTP method: {e}"))?;

    let mut headers = HeaderMap::new();
    for (k, v) in &req.headers {
        let resolved_v =
            resolve_placeholders(state, v, req.google_oauth_client_id.as_deref()).await?;
        let name = HeaderName::from_str(k).map_err(|e| format!("Invalid header name '{k}': {e}"))?;
        let val = HeaderValue::from_str(&resolved_v)
            .map_err(|e| format!("Invalid header value for '{k}': {e}"))?;
        headers.insert(name, val);
    }

    let mut builder = state.http_client.request(method, &resolved_url).headers(headers);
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
    let timeout = std::time::Duration::from_millis(req.timeout_ms.unwrap_or(15_000));
    let builder = build_request(state, &req).await?.timeout(timeout);
    let resp = builder.send().await.map_err(|e| {
        if e.is_timeout() {
            "TIMEOUT: Request timed out".to_string()
        } else {
            format!("Network request failed: {e}")
        }
    })?;
    let status = resp.status().as_u16();
    let body = tokio::time::timeout(timeout, resp.text())
        .await
        .map_err(|_| "TIMEOUT: Reading response body timed out".to_string())?
        .map_err(|e| format!("Failed reading response body: {e}"))?;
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

    let resp = match builder.send().await {
        Ok(r) => r,
        Err(e) => {
            cleanup_cancel(state, &request_id);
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
    };

    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        let err_body = resp.text().await.unwrap_or_default();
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
            next = stream.next() => {
                match next {
                    Some(Ok(bytes)) => {
                        pending_bytes.extend_from_slice(&bytes);
                        // Decode valid UTF-8 prefix safely across multi-byte Hebrew/Emoji boundaries
                        match std::str::from_utf8(&pending_bytes) {
                            Ok(valid) => {
                                let text = valid.to_string();
                                pending_bytes.clear();
                                let _ = app.emit("ai-stream-chunk", StreamChunkEvent {
                                    request_id: request_id.clone(),
                                    chunk: Some(text),
                                    done: false,
                                    status: Some(status),
                                    error: None,
                                });
                            }
                            Err(err) => {
                                let valid_up_to = err.valid_up_to();
                                if valid_up_to > 0 {
                                    let text = String::from_utf8_lossy(&pending_bytes[..valid_up_to]).to_string();
                                    pending_bytes.drain(..valid_up_to);
                                    let _ = app.emit("ai-stream-chunk", StreamChunkEvent {
                                        request_id: request_id.clone(),
                                        chunk: Some(text),
                                        done: false,
                                        status: Some(status),
                                        error: None,
                                    });
                                }
                            }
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
