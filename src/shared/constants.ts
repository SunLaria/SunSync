export const APP_CONSTANTS = {
  APP_NAME: 'SunSync',
  DEFAULT_COMPANION_PORT: 17842,
  MIN_COMPANION_PORT: 1024,
  MAX_COMPANION_PORT: 65535,
  MIN_FONT_SIZE: 11,
  MAX_FONT_SIZE: 18,
  DEFAULT_FONT_SIZE: 13,
  FALLBACK_TTFB_TIMEOUT_MS: 16_000,
  FINAL_TTFB_TIMEOUT_MS: 55_000,
  TOPIC_ROUTER_TIMEOUT_MS: 4_500,
  DEFAULT_DAILY_BUDGET_WARNING_USD: 1.0,
} as const;

/**
 * Validates external URLs before opening them via Tauri opener.
 * Only HTTPS destinations (no javascript:, file:, data:, or arbitrary shell schemes) are permitted.
 */
export function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Redacts API keys, Bearer tokens, and query secrets from client-side diagnostic messages.
 */
export function redactClientSecrets(input: string): string {
  return input
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_GEMINI_KEY]')
    .replace(/\bsk-[0-9A-Za-z_-]{16,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bGOCSPX-[0-9A-Za-z_-]{12,}\b/g, '[REDACTED_OAUTH_SECRET]')
    .replace(/\bya29\.[0-9A-Za-z._-]{20,}\b/g, '[REDACTED_OAUTH_TOKEN]')
    .replace(/([?&](?:key|token|pair|pin|session)=)[^&\s]+/gi, '$1[REDACTED]');
}
