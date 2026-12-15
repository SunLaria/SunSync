import { HttpStatusError, transportRequest, transportStream } from './transport';
import {
  isAuthFailure,
  type AICompletionResult,
  type AIMessageInput,
  type AIProvider,
  type AIStreamRequest,
  type TestConnectionResult,
} from './types';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

function toAnthropicMessages(messages: AIMessageInput[]) {
  return messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      if (m.attachments?.length) {
        const blocks: Array<Record<string, unknown>> = [];
        for (const att of m.attachments) {
          if (att.mimeType === 'application/pdf') {
            blocks.push({
              type: 'document',
              source: {
                type: 'base64',
                media_type: 'application/pdf',
                data: att.dataBase64,
              },
            });
          } else if (att.mimeType.startsWith('image/')) {
            blocks.push({
              type: 'image',
              source: {
                type: 'base64',
                media_type: att.mimeType,
                data: att.dataBase64,
              },
            });
          }
        }
        if (m.content.trim()) {
          blocks.push({ type: 'text', text: m.content });
        }
        return { role: m.role, content: blocks };
      }
      return { role: m.role, content: m.content };
    });
}

export class AnthropicProvider implements AIProvider {
  public readonly id = 'anthropic' as const;

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'x-api-key': '{{SECRET:anthropic_api_key}}',
      'anthropic-version': ANTHROPIC_VERSION,
    };
  }

  async streamChat(req: AIStreamRequest): Promise<AICompletionResult> {
    const body = {
      model: req.model,
      max_tokens: req.maxTokens ?? 4096,
      temperature: req.temperature ?? 0.4,
      system: req.systemPrompt || undefined,
      stream: true,
      messages: toAnthropicMessages(req.messages),
    };

    let fullText = '';
    let sseBuffer = '';

    await transportStream(
      {
        method: 'POST',
        url: ANTHROPIC_URL,
        headers: this.headers(),
        body: JSON.stringify(body),
        timeoutMs: req.timeoutMs,
        signal: req.signal,
      },
      (chunk) => {
        sseBuffer += chunk;
        const lines = sseBuffer.split(/\r?\n/);
        sseBuffer = lines.pop() ?? '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          try {
            const parsed = JSON.parse(payload);
            if (parsed.type === 'content_block_delta' && parsed.delta?.type === 'text_delta') {
              const token: string = parsed.delta.text ?? '';
              if (token) {
                fullText += token;
                req.onToken(token);
              }
            }
          } catch {
            // Partial chunk
          }
        }
      }
    );

    return { text: fullText, modelUsed: req.model };
  }

  async completeJSON(
    prompt: string,
    model: string,
    attachments?: import('@shared/types').AttachmentRecord[]
  ): Promise<string> {
    const imageAtts = (attachments ?? []).filter(
      (a) => a.mimeType.startsWith('image/') && a.dataBase64
    );
    const userContent =
      imageAtts.length > 0
        ? [
            ...imageAtts.slice(0, 2).map((att) => ({
              type: 'image',
              source: {
                type: 'base64',
                media_type: att.mimeType,
                data: att.dataBase64,
              },
            })),
            { type: 'text', text: prompt },
          ]
        : prompt;

    const res = await transportRequest({
      method: 'POST',
      url: ANTHROPIC_URL,
      headers: this.headers(),
      body: JSON.stringify({
        model,
        max_tokens: 220,
        temperature: 0.1,
        system: 'Return ONLY raw JSON without markdown fences.',
        messages: [{ role: 'user', content: userContent }],
      }),
      timeoutMs: 5500,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new HttpStatusError(res.status, res.body);
    }
    const parsed = JSON.parse(res.body);
    return parsed?.content?.[0]?.text ?? '{}';
  }

  async testConnection(model: string, signal?: AbortSignal): Promise<TestConnectionResult> {
    try {
      const res = await transportRequest({
        method: 'POST',
        url: ANTHROPIC_URL,
        headers: this.headers(),
        body: JSON.stringify({
          model,
          max_tokens: 32,
          messages: [{ role: 'user', content: 'Hi' }],
        }),
        timeoutMs: 12000,
        signal,
      });
      if (res.status >= 200 && res.status < 300) {
        return { ok: true, status: res.status, message: `מחובר בהצלחה ל-${model}` };
      }
      return {
        ok: false,
        status: res.status,
        isAuthError: isAuthFailure(res.status, res.body),
        message: `שגיאה ${res.status}: ${res.body.slice(0, 180)}`,
      };
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }
}
