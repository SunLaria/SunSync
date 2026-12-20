use keyring::Entry;

const SERVICE_BASE: &str = "SunSync.Credentials";
const LEGACY_SERVICE_BASE: &str = "StudyLensAI.Credentials";

/// Optional SUNSYNC_CRED_SUFFIX isolates a throw-away test profile from the real saved keys.
fn suffix() -> String {
    std::env::var("SUNSYNC_CRED_SUFFIX").unwrap_or_default()
}
fn service_name() -> String {
    format!("{SERVICE_BASE}{}", suffix())
}
fn legacy_service_name() -> String {
    format!("{LEGACY_SERVICE_BASE}{}", suffix())
}

/// Allowed secret keys stored in Windows Credential Manager.
pub fn validate_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > 64 {
        return Err("Invalid secret key length".to_string());
    }
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
    {
        return Err("Secret key contains invalid characters".to_string());
    }
    Ok(())
}

const PROXY_ALLOWED_SECRET_KEYS: &[&str] = &[
    "gemini_api_key",
    "openai_api_key",
    "anthropic_api_key",
    "openrouter_api_key",
    "deepseek_api_key",
];

pub fn set_secret(key: &str, value: &str) -> Result<(), String> {
    validate_key(key)?;
    if value.trim().is_empty() {
        return delete_secret(key);
    }
    let entry = Entry::new(&service_name(), key).map_err(|e| format!("Keyring init failed: {e}"))?;
    entry
        .set_password(value)
        .map_err(|e| format!("Failed to store secret '{key}': {e}"))?;
    // Clean up any legacy pre-rebrand entry so it can never resurrect later
    if let Ok(legacy) = Entry::new(&legacy_service_name(), key) {
        let _ = legacy.delete_credential();
    }
    Ok(())
}

pub fn get_secret(key: &str) -> Result<Option<String>, String> {
    validate_key(key)?;
    let entry = Entry::new(&service_name(), key).map_err(|e| format!("Keyring init failed: {e}"))?;
    match entry.get_password() {
        Ok(val) => Ok(Some(val)),
        Err(keyring::Error::NoEntry) => {
            // Backward-compatibility with credentials saved before rebranding to SunSync
            if let Ok(legacy) = Entry::new(&legacy_service_name(), key) {
                if let Ok(val) = legacy.get_password() {
                    return Ok(Some(val));
                }
            }
            Ok(None)
        }
        Err(e) => Err(format!("Failed to read secret '{key}': {e}")),
    }
}

pub fn delete_secret(key: &str) -> Result<(), String> {
    validate_key(key)?;
    if let Ok(legacy) = Entry::new(&legacy_service_name(), key) {
        let _ = legacy.delete_credential();
    }
    let entry = Entry::new(&service_name(), key).map_err(|e| format!("Keyring init failed: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete secret '{key}': {e}")),
    }
}

pub fn has_secret(key: &str) -> bool {
    matches!(get_secret(key), Ok(Some(v)) if !v.is_empty())
}

/// Replaces `{{SECRET:key_name}}` placeholders inside strings (e.g., HTTP headers or URLs)
/// right inside Rust in a single forward pass with an explicit API-key allowlist so raw
/// credentials never leak to frontend state and OAuth refresh/client secrets cannot be exfiltrated.
pub fn resolve_secret_placeholders(input: &str) -> Result<String, String> {
    let mut output = String::with_capacity(input.len());
    let mut cursor = 0;
    while let Some(rel_start) = input[cursor..].find("{{SECRET:") {
        let start = cursor + rel_start;
        output.push_str(&input[cursor..start]);
        let key_start = start + 9;
        let Some(rel_end) = input[key_start..].find("}}") else {
            output.push_str(&input[start..]);
            return Ok(output);
        };
        let key = &input[key_start..key_start + rel_end];
        if !PROXY_ALLOWED_SECRET_KEYS.contains(&key) {
            return Err(format!("Secret key '{key}' is not permitted in AI proxy requests"));
        }
        let secret_val = get_secret(key)?
            .ok_or_else(|| format!("Missing credential '{key}' in Windows Credential Manager"))?;
        output.push_str(&secret_val);
        cursor = key_start + rel_end + 2;
    }
    output.push_str(&input[cursor..]);
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_secret_keys_and_non_allowlisted_placeholders() {
        assert!(validate_key("").is_err());
        assert!(validate_key("bad key!").is_err());
        assert!(validate_key("gemini_api_key").is_ok());

        // Refresh tokens and client secrets MUST NEVER be substituted in AI proxy placeholders
        assert!(resolve_secret_placeholders("Bearer {{SECRET:google_oauth_refresh_token}}").is_err());
        assert!(resolve_secret_placeholders("{{SECRET:google_oauth_client_secret}}").is_err());
        assert_eq!(
            resolve_secret_placeholders("no placeholders here").unwrap(),
            "no placeholders here"
        );
    }
}
