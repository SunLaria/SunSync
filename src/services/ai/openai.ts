import type { ProviderId } from '@shared/types';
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

/** OpenAI reasoning families: no temperature, and they think before the first token. */
export const isReasoningModel = (model: string) => /^(o\d|gpt-([5-9]|\d{2}))/i.test(model);

interface OpenAICompatConfig {
  id: ProviderId;
  baseUrl: string;
  secretKey?: string;
  extraHeaders?: Record<string, string>;
}

function toOpenAIMessages(systemPrompt: string, messages: AIMessageInput[]) {
  const result: Array<Record<string, unknown>> = [];
  if (systemPrompt.trim()) {
    result.push({ role: 'system', content: systemPrompt });
  }
  for (const m of trimToUserTurn(messages)) {
    if (m.attachments?.length) {
      const contentParts: Array<Record<string, unknown>> = [];
      if (m.content.trim()) {
        contentParts.push({ type: 'text', text: m.content });
      }
      for (const att of m.attachments) {
        if (att.mimeType.startsWith('image/')) {
          contentParts.push({
            type: 'image_url',
            image_url: {
              url: `data:${att.mimeType};base64,${att.dataBase64}`,
              detail: 'auto',
            },
          });
        } else if (att.mimeType === 'application/pdf') {
          contentParts.push({
            type: 'file',
            file: {
              filename: 'document.pdf',
              file_data: `data:application/pdf;base64,${att.dataBase64}`,
            },
          });
        } else {
          contentParts.push({
            type: 'text',
            text: `[Attached file (${att.mimeType}) — binary preview not supported by this provider]`,
          });
        }
      }
      result.push({ role: m.role, content: contentParts });
    } else {
      result.push({ role: m.role, content: m.content });
    }
  }
  return result;
}

export class OpenAICompatibleProvider implements AIProvider {
  public readonly id: ProviderId;
  private readonly cfg: OpenAICompatConfig;

  constructor(cfg: OpenAICompatConfig) {
    this.id = cfg.id;
    this.cfg = cfg;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(this.cfg.extraHeaders ?? {}),
    };
    if (this.cfg.secretKey) {
      headers['Authorization'] = `Bearer {{SECRET:${this.cfg.secretKey}}}`;
    }
    return headers;
  }

  private chatEndpoint(): string {
    const base = this.cfg.baseUrl.replace(/\/+$/, '');
    return base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
  }

  /** OpenAI takes `max_completion_tokens` on every chat model; the others use `max_tokens`. */
  private tokenLimit(limit: number): Record<string, number> {
    return this.id === 'openai' ? { max_completion_tokens: limit } : { max_tokens: limit };
  }

  async streamChat(req: AIStreamRequest): Promise<AICompletionResult> {
    const reasoning = isReasoningModel(req.model);
    let messages = req.messages;
    if (this.id === 'deepseek') {
      // DeepSeek's API is text-only: say so plainly instead of failing with an API error
      const last = messages[messages.length - 1];
      if (last?.attachments?.some((a) => a.mimeType.startsWith('image/'))) {
        throw new HttpStatusError(
          0,
          'DeepSeek cannot read images. Choose a provider with vision (Gemini, Claude, OpenAI, OpenRouter or a local vision model). / DeepSeek לא קורא תמונות. בחר ספק עם ראייה.'
        );
      }
      messages = messages.map((m) =>
        m.attachments?.length
          ? { role: m.role, content: `${m.content}\n[An image was attached earlier]` }
          : m
      );
    }
    const body: Record<string, unknown> = {
      model: req.model,
      stream: true,
      messages: toOpenAIMessages(req.systemPrompt, messages),
    };
    if (this.id === 'openai' || this.id === 'openrouter' || this.id === 'deepseek') {
      body.stream_options = { include_usage: true };
    }
    if (!reasoning) {
      body.temperature = req.temperature ?? 0.4;
      Object.assign(body, this.tokenLimit(req.maxTokens ?? 8192));
    } else {
      Object.assign(body, this.tokenLimit(req.maxTokens ?? 16000));
      if (req.thinkingLevel && req.thinkingLevel !== 'auto') {
        body.reasoning_effort = req.thinkingLevel === 'xhigh' ? 'high' : req.thinkingLevel;
      }
    }
    if (this.id === 'openrouter' && req.thinkingLevel && req.thinkingLevel !== 'auto') {
      body.reasoning = {
        effort: req.thinkingLevel === 'xhigh' ? 'high' : req.thinkingLevel,
      };
    }

    let fullText = '';
    let sseBuffer = '';
    let measuredUsage: AICompletionResult['usage'] | undefined;
    let failure: HttpStatusError | null = null;

    await transportStream(
      {
        method: 'POST',
        url: this.chatEndpoint(),
        headers: this.buildHeaders(),
        body: JSON.stringify(body),
        timeoutMs: req.timeoutMs,
        // Reasoning and local models can stay silent for a long time before the next token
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
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payload);
            if (parsed?.error) {
              failure = new HttpStatusError(
                Number(parsed.error.code) || 500,
                parsed.error.message ?? 'Provider stream error'
              );
            }
            const delta: string | undefined = parsed?.choices?.[0]?.delta?.content;
            if (delta) {
              fullText += delta;
              req.onToken(delta);
            }
            if (parsed?.usage && (typeof parsed.usage.prompt_tokens === 'number' || typeof parsed.usage.completion_tokens === 'number')) {
              measuredUsage = {
                inputTokens: Number(parsed.usage.prompt_tokens ?? 0),
                outputTokens: Number(parsed.usage.completion_tokens ?? 0),
                thoughtsTokens: Number(parsed.usage.completion_tokens_details?.reasoning_tokens ?? 0),
                measured: true,
              };
            }
          } catch {
            // Incomplete JSON chunk
          }
        }
      }
    );

    if (failure) throw failure;

    return { text: fullText, modelUsed: req.model, usage: measuredUsage };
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
              type: 'image_url',
              image_url: { url: `data:${att.mimeType};base64,${att.dataBase64}` },
            })),
            { type: 'text', text: prompt },
          ]
        : prompt;

    const reasoning = isReasoningModel(model);
    const body: Record<string, unknown> = {
      model,
      stream: false,
      messages: [
        { role: 'system', content: 'Return ONLY valid raw JSON with no markdown fences.' },
        { role: 'user', content: userContent },
      ],
    };
    if (reasoning) {
      Object.assign(body, this.tokenLimit(2000));
    } else {
      body.temperature = 0.1;
      Object.assign(body, this.tokenLimit(220));
    }
    const res = await transportRequest({
      method: 'POST',
      url: this.chatEndpoint(),
      headers: this.buildHeaders(),
      body: JSON.stringify(body),
      timeoutMs: 5500,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new HttpStatusError(res.status, res.body);
    }
    const parsed = JSON.parse(res.body);
    return parsed?.choices?.[0]?.message?.content ?? '{}';
  }

  async testConnection(model: string, signal?: AbortSignal): Promise<TestConnectionResult> {
    try {
      // For local servers, check /v1/models or Ollama /api/tags first
      if (!this.cfg.secretKey) {
        const base = this.cfg.baseUrl.replace(/\/+$/, '');
        const probeUrl = this.id === 'ollama' ? `${base}/api/tags` : `${base}/v1/models`;
        const probe = await transportRequest({
          method: 'GET',
          url: probeUrl,
          headers: {},
          timeoutMs: 4500,
          signal,
        });
        if (probe.status >= 200 && probe.status < 300) {
          return { ok: true, status: probe.status, message: `Local server (${this.id}) is ready!` };
        }
        return {
          ok: false,
          status: probe.status,
          message: `Local server did not respond (HTTP ${probe.status})`,
        };
      }

      const probeBody: Record<string, unknown> = {
        model,
        messages: [{ role: 'user', content: 'Hi' }],
        // Reasoning models spend tokens thinking and reject a tiny limit
        ...this.tokenLimit(isReasoningModel(model) ? 1024 : 32),
      };

      const res = await transportRequest({
        method: 'POST',
        url: this.chatEndpoint(),
        headers: this.buildHeaders(),
        body: JSON.stringify(probeBody),
        timeoutMs: 12000,
        signal,
      });
      if (res.status >= 200 && res.status < 300) {
        return { ok: true, status: res.status, message: `Connected to ${model}` };
      }
      return {
        ok: false,
        status: res.status,
        isAuthError: isAuthFailure(res.status, res.body),
        message: `HTTP ${res.status}: ${res.body.slice(0, 180)}`,
      };
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }
}

/** Fetches installed models from a local Ollama server. */
export async function fetchOllamaModels(baseUrl: string, signal?: AbortSignal): Promise<string[]> {
  try {
    const clean = baseUrl.replace(/\/+$/, '');
    const res = await transportRequest({
      method: 'GET',
      url: `${clean}/api/tags`,
      headers: {},
      timeoutMs: 4500,
      signal,
    });
    if (res.status < 200 || res.status >= 300) return [];
    const data = JSON.parse(res.body);
    const models: Array<{ name?: string }> = data?.models ?? [];
    return models.map((m) => m.name).filter((n): n is string => Boolean(n));
  } catch {
    return [];
  }
}
