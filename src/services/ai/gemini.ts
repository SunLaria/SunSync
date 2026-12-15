import type { AttachmentRecord, ProviderId } from '@shared/types';
import { HttpStatusError, transportRequest, transportStream } from './transport';
import {
  isAuthFailure,
  isRetryableModelFailure,
  type AICompletionResult,
  type AIMessageInput,
  type AIProvider,
  type AIStreamRequest,
  type TestConnectionResult,
} from './types';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const FALLBACK_CHAIN: Record<string, string[]> = {
  'gemini-4-carbon': ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  'gemini-4-neon': ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  'gemini-4-hydrogen': ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  'gemini-3.8-flash': ['gemini-3.6-flash', 'gemini-3.5-flash-lite'],
  'gemini-3.6-flash': ['gemini-3.5-flash-lite'],
};

/**
 * Fetches live available chat/vision Gemini models directly from Google's API,
 * automatically excluding Live, TTS, native-audio, embedding, and image/video-only models.
 */
export async function fetchGeminiModels(
  mode: 'oauth' | 'apikey',
  googleClientId?: string,
  signal?: AbortSignal
): Promise<Array<{ id: string; label: string }>> {
  try {
    const headers: Record<string, string> = {};
    let url = GEMINI_BASE;
    if (mode === 'oauth') {
      headers['Authorization'] = 'Bearer {{GOOGLE_OAUTH_TOKEN}}';
    } else {
      url = `${GEMINI_BASE}?key={{SECRET:gemini_api_key}}`;
    }

    const res = await transportRequest({
      method: 'GET',
      url,
      headers,
      googleOAuthClientId: googleClientId,
      timeoutMs: 6000,
      signal,
    });
    if (res.status < 200 || res.status >= 300) return [];

    const data = JSON.parse(res.body);
    const models: Array<{
      name?: string;
      displayName?: string;
      supportedGenerationMethods?: string[];
    }> = data?.models ?? [];

    const excludedKeywords = [
      'live',
      'tts',
      'audio',
      'embedding',
      'imagen',
      'veo',
      'aqa',
      'robotics',
      'computer-use',
      'preview',
      'transcribe',
      'nano',
      'banana',
      'exp',
      'experimental',
      'image',
    ];

    return models
      .filter((m) => {
        const id = (m.name || '').replace(/^models\//, '').toLowerCase();
        const display = (m.displayName || '').toLowerCase();
        if (!id.startsWith('gemini-')) return false;
        if (!m.supportedGenerationMethods?.includes('generateContent')) return false;
        if (excludedKeywords.some((kw) => id.includes(kw) || display.includes(kw))) return false;
        return true;
      })
      .map((m) => ({
        id: (m.name || '').replace(/^models\//, ''),
        label: m.displayName || (m.name || '').replace(/^models\//, ''),
      }));
  } catch {
    return [];
  }
}

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
}

function toGeminiContents(messages: AIMessageInput[]) {
  return messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      const parts: GeminiPart[] = [];
      if (m.attachments?.length) {
        for (const att of m.attachments) {
          parts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: att.dataBase64,
            },
          });
        }
      }
      if (m.content.trim()) {
        parts.push({ text: m.content });
      }
      return {
        role: m.role === 'assistant' ? 'model' : 'user',
        parts,
      };
    });
}

export class GeminiProvider implements AIProvider {
  public readonly id: ProviderId;
  private readonly mode: 'oauth' | 'apikey';
  private readonly googleClientId?: string;

  constructor(mode: 'oauth' | 'apikey', googleClientId?: string) {
    this.mode = mode;
    this.id = mode === 'oauth' ? 'gemini_oauth' : 'gemini_apikey';
    this.googleClientId = googleClientId;
  }

  private buildEndpoint(model: string, action: 'streamGenerateContent' | 'generateContent'): {
    url: string;
    headers: Record<string, string>;
  } {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const sseParam = action === 'streamGenerateContent' ? 'alt=sse' : '';

    if (this.mode === 'oauth') {
      headers['Authorization'] = 'Bearer {{GOOGLE_OAUTH_TOKEN}}';
      const qs = sseParam ? `?${sseParam}` : '';
      return { url: `${GEMINI_BASE}/${model}:${action}${qs}`, headers };
    }

    const qs = sseParam
      ? `?${sseParam}&key={{SECRET:gemini_api_key}}`
      : `?key={{SECRET:gemini_api_key}}`;
    return { url: `${GEMINI_BASE}/${model}:${action}${qs}`, headers };
  }

  async streamChat(req: AIStreamRequest): Promise<AICompletionResult> {
    const candidates = [req.model, ...(FALLBACK_CHAIN[req.model] ?? [])];
    let lastError: unknown;

    for (let i = 0; i < candidates.length; i++) {
      const model = candidates[i];
      if (i > 0) {
        req.onModelFallback?.(candidates[i - 1], model);
      }
      try {
        const text = await this.streamWithModel(model, req);
        return { text, modelUsed: model };
      } catch (err) {
        lastError = err;
        const canRetry =
          err instanceof HttpStatusError && isRetryableModelFailure(err.status, err.message);
        if (canRetry && i < candidates.length - 1) {
          continue;
        }
        throw err;
      }
    }

    throw lastError ?? new Error('Gemini streaming failed');
  }

  private async streamWithModel(model: string, req: AIStreamRequest): Promise<string> {
    const { url, headers } = this.buildEndpoint(model, 'streamGenerateContent');
    const payload = {
      systemInstruction: req.systemPrompt
        ? { parts: [{ text: req.systemPrompt }] }
        : undefined,
      contents: toGeminiContents(req.messages),
      generationConfig: {
        temperature: req.temperature ?? 0.4,
        maxOutputTokens: req.maxTokens ?? 4096,
      },
    };

    let fullText = '';
    let sseBuffer = '';

    await transportStream(
      {
        method: 'POST',
        url,
        headers,
        body: JSON.stringify(payload),
        googleOAuthClientId: this.googleClientId,
        signal: req.signal,
      },
      (chunk) => {
        sseBuffer += chunk;
        const lines = sseBuffer.split(/\r?\n/);
        sseBuffer = lines.pop() ?? '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr || jsonStr === '[DONE]') continue;
          try {
            const parsed = JSON.parse(jsonStr);
            const parts: Array<{ text?: string }> =
              parsed?.candidates?.[0]?.content?.parts ?? [];
            for (const p of parts) {
              if (p.text) {
                fullText += p.text;
                req.onToken(p.text);
              }
            }
          } catch {
            // Partial JSON line handled on next chunk
          }
        }
      }
    );

    return fullText;
  }

  async completeJSON(
    prompt: string,
    model: string,
    attachments?: AttachmentRecord[]
  ): Promise<string> {
    const { url, headers } = this.buildEndpoint(model, 'generateContent');
    const parts: Array<Record<string, unknown>> = [];
    if (attachments?.length) {
      for (const att of attachments.slice(0, 2)) {
        if (att.mimeType.startsWith('image/') && att.dataBase64) {
          parts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: att.dataBase64,
            },
          });
        }
      }
    }
    parts.push({ text: prompt });

    const payload = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 220,
        responseMimeType: 'application/json',
      },
    };
    const res = await transportRequest({
      method: 'POST',
      url,
      headers,
      body: JSON.stringify(payload),
      googleOAuthClientId: this.googleClientId,
      timeoutMs: 5500,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new HttpStatusError(res.status, res.body);
    }
    const parsed = JSON.parse(res.body);
    return parsed?.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
  }

  async testConnection(model: string, signal?: AbortSignal): Promise<TestConnectionResult> {
    try {
      const { url, headers } = this.buildEndpoint(model, 'generateContent');
      const res = await transportRequest({
        method: 'POST',
        url,
        headers,
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
          generationConfig: { maxOutputTokens: 64 },
        }),
        googleOAuthClientId: this.googleClientId,
        timeoutMs: 14000,
        signal,
      });
      if (res.status >= 200 && res.status < 300) {
        return { ok: true, status: res.status, message: `מחובר בהצלחה ל-${model}` };
      }
      return {
        ok: false,
        status: res.status,
        isAuthError: isAuthFailure(res.status, res.body),
        message: `HTTP ${res.status}: ${res.body.slice(0, 140)}`,
      };
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }
}
