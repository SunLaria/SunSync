import type { AttachmentRecord, ProviderId } from '@shared/types';
import { HttpStatusError, transportRequest, transportStream } from './transport';
import {
  isAuthFailure,
  trimToUserTurn,
  type AICompletionResult,
  type AIMessageInput,
  type AIProvider,
  type AIStreamRequest,
  type TestConnectionResult,
} from './types';

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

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
  return trimToUserTurn(messages)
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
    return this.streamWithModel(req.model, req);
  }

  private async streamWithModel(model: string, req: AIStreamRequest): Promise<AICompletionResult> {
    const { url, headers } = this.buildEndpoint(model, 'streamGenerateContent');
    const generationConfig: Record<string, unknown> = {
      temperature: req.temperature ?? 0.4,
      maxOutputTokens: req.maxTokens ?? 8192,
    };

    // Apply thinkingBudget for Gemini 2.5 / 3 / 4 models when user explicitly selects a thinking level
    if (
      req.thinkingLevel &&
      req.thinkingLevel !== 'auto' &&
      /gemini-(2\.5|3|4|5)/i.test(model)
    ) {
      const budgetMap: Record<string, number> = {
        low: 1024,
        medium: 4096,
        high: 12288,
        xhigh: 24576,
      };
      const budget = budgetMap[req.thinkingLevel];
      if (budget) {
        generationConfig.thinkingConfig = { thinkingBudget: budget };
        if ((generationConfig.maxOutputTokens as number) < budget + 4096) {
          generationConfig.maxOutputTokens = Math.min(65536, budget + 8192);
        }
      }
    }

    const payload = {
      systemInstruction: req.systemPrompt
        ? { parts: [{ text: req.systemPrompt }] }
        : undefined,
      contents: toGeminiContents(req.messages),
      generationConfig,
    };

    let fullText = '';
    let sseBuffer = '';
    let measuredUsage: AICompletionResult['usage'] | undefined;

    await transportStream(
      {
        method: 'POST',
        url,
        headers,
        body: JSON.stringify(payload),
        googleOAuthClientId: this.googleClientId,
        timeoutMs: req.timeoutMs,
        idleTimeoutMs: 120_000,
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
            const parts: Array<{ text?: string; thought?: boolean }> =
              parsed?.candidates?.[0]?.content?.parts ?? [];
            for (const p of parts) {
              if (p.text && !p.thought) {
                fullText += p.text;
                req.onToken(p.text);
              }
            }
            const um = parsed?.usageMetadata;
            if (um && (typeof um.promptTokenCount === 'number' || typeof um.candidatesTokenCount === 'number')) {
              measuredUsage = {
                inputTokens: Number(um.promptTokenCount ?? 0),
                outputTokens: Number(um.candidatesTokenCount ?? 0),
                thoughtsTokens: Number(um.thoughtsTokenCount ?? 0),
                measured: true,
              };
            }
          } catch {
            // Partial JSON line handled on next chunk
          }
        }
      }
    );

    return { text: fullText, modelUsed: model, usage: measuredUsage };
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
        return { ok: true, status: res.status, message: `Connected to ${model}` };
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
