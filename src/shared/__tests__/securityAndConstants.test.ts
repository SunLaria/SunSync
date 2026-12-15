import { describe, expect, it } from 'vitest';
import { isSafeExternalUrl, redactClientSecrets } from '../constants';
import { getDirection, STRINGS } from '../i18n';

describe('Security Utilities', () => {
  it('only permits HTTPS external URLs', () => {
    expect(isSafeExternalUrl('https://aistudio.google.com/apikey')).toBe(true);
    expect(isSafeExternalUrl('https://ollama.com/download')).toBe(true);
    expect(isSafeExternalUrl('http://example.com')).toBe(false);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('file:///C:/Windows/System32/cmd.exe')).toBe(false);
    expect(isSafeExternalUrl('not-a-url')).toBe(false);
  });

  it('redacts API keys, OAuth secrets, and query credentials', () => {
    const raw =
      'Error with AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ1234 and sk-proj-1234567890abcdef and ?pair=abc123&pin=9999';
    const clean = redactClientSecrets(raw);
    expect(clean).not.toContain('AIzaSy');
    expect(clean).not.toContain('sk-proj-');
    expect(clean).not.toContain('abc123');
    expect(clean).not.toContain('9999');
    expect(clean).toContain('[REDACTED_GEMINI_KEY]');
    expect(clean).toContain('[REDACTED_API_KEY]');
  });
});

describe('Localization & RTL Directionality', () => {
  it('maps Hebrew to RTL and English to LTR consistently', () => {
    expect(getDirection('he')).toBe('rtl');
    expect(getDirection('en')).toBe('ltr');
    expect(STRINGS.he.dir).toBe('rtl');
    expect(STRINGS.en.dir).toBe('ltr');
  });
});
