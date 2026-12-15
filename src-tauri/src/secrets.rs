use keyring::Entry;

const SERVICE_NAME: &str = "SunSync.Credentials";
const LEGACY_SERVICE_NAME: &str = "StudyLensAI.Credentials";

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

pub fn set_secret(key: &str, value: &str) -> Result<(), String> {
    validate_key(key)?;
    let entry = Entry::new(SERVICE_NAME, key).map_err(|e| format!("Keyring init failed: {e}"))?;
    if value.trim().is_empty() {
        let _ = entry.delete_credential();
        return Ok(());
    }
    entry
        .set_password(value)
        .map_err(|e| format!("Failed to store secret '{key}': {e}"))
}

pub fn get_secret(key: &str) -> Result<Option<String>, String> {
    validate_key(key)?;
    let entry = Entry::new(SERVICE_NAME, key).map_err(|e| format!("Keyring init failed: {e}"))?;
    match entry.get_password() {
        Ok(val) => Ok(Some(val)),
        Err(keyring::Error::NoEntry) => {
            // Backward-compatibility with credentials saved before rebranding to SunSync
            if let Ok(legacy) = Entry::new(LEGACY_SERVICE_NAME, key) {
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
    if let Ok(legacy) = Entry::new(LEGACY_SERVICE_NAME, key) {
        let _ = legacy.delete_credential();
    }
    let entry = Entry::new(SERVICE_NAME, key).map_err(|e| format!("Keyring init failed: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete secret '{key}': {e}")),
    }
}

pub fn has_secret(key: &str) -> bool {
    matches!(get_secret(key), Ok(Some(v)) if !v.is_empty())
}

/// Replaces `{{SECRET:key_name}}` placeholders inside strings (e.g., HTTP headers or URLs)
/// right inside Rust so raw credentials don't need to be persisted in frontend state.
pub fn resolve_secret_placeholders(input: &str) -> Result<String, String> {
    let mut output = input.to_string();
    while let Some(start) = output.find("{{SECRET:") {
        let rest = &output[start + 9..];
        let Some(end) = rest.find("}}") else {
            break;
        };
        let key = &rest[..end];
        let secret_val = get_secret(key)?
            .ok_or_else(|| format!("Missing credential '{key}' in Windows Credential Manager"))?;
        let placeholder = format!("{{{{SECRET:{key}}}}}");
        output = output.replacen(&placeholder, &secret_val, 1);
    }
    Ok(output)
}
