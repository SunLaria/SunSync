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

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

/** 5.5 for `claude-opus-5-5`, 4 for `claude-sonnet-4-20250514`, 3.7 for `claude-3-7-sonnet`. */
export function claudeVersion(model: string): number {
  const m = model.toLowerCase();
  const match =
    /claude-(?:opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(m) ??
    /claude-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(m);
  return match ? Number(`${match[1]}.${match[2] ?? 0}`) : 0;
}

/** Models that may decline a request and can hand it to another model server-side. */
const supportsServerFallback = (model: string) => /claude-(opus-5|sonnet-5-5|fable-5)/.test(model);

/**
 * Request fields for the chosen thinking level. Claude 4.6+ takes adaptive thinking plus an
 * effort level (a token budget is rejected); older models only understand a token budget.
 */
export function claudeThinkingParams(
  model: string,
  level: AIStreamRequest['thinkingLevel']
): Record<string, unknown> {
  const version = claudeVersion(model);
  if (version >= 4.6 && !/haiku-4/.test(model)) {
    // "summarized" keeps data flowing while the model thinks, so the stream is not taken for stalled
    const thinking = { type: 'adaptive', display: 'summarized' };
    if (!level || level === 'auto') return { thinking };
    const effort = level === 'xhigh' && version < 4.7 ? 'high' : level;
    return { thinking, output_config: { effort } };
  }
  if (version >= 3.7 && level && level !== 'auto') {
    const budget = { low: 1024, medium: 4096, high: 8192, xhigh: 12000 }[level] ?? 4096;
    return { thinking: { type: 'enabled', budget_tokens: budget } };
  }
  return {};
}

export function toAnthropicMessages(messages: AIMessageInput[]) {
  return trimToUserTurn(messages).map((m) => {
    if (!m.attachments?.length) return { role: m.role, content: m.content };
    const blocks: Array<Record<string, unknown>> = [];
    for (const att of m.attachments) {
      const source = { type: 'base64', media_type: att.mimeType, data: att.dataBase64 };
      if (att.mimeType === 'application/pdf') {
        blocks.push({ type: 'document', source });
      } else if (/^image\/(jpeg|png|gif|webp)$/.test(att.mimeType)) {
        blocks.push({ type: 'image', source });
      }
    }
    if (m.content.trim()) blocks.push({ type: 'text', text: m.content });
    return { role: m.role, content: blocks };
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
    const fallback = supportsServerFallback(req.model);
    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxTokens ?? 16000,
      system: req.systemPrompt || undefined,
      stream: true,
      messages: toAnthropicMessages(req.messages),
      ...claudeThinkingParams(req.model, req.thinkingLevel),
      ...(fallback ? { fallbacks: 'default' } : {}),
    };

    let fullText = '';
    let sseBuffer = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let hasMeasuredUsage = false;
    let servedBy = req.model;
    let failure: HttpStatusError | null = null;

    await transportStream(
      {
        method: 'POST',
        url: ANTHROPIC_URL,
        headers: {
          ...this.headers(),
          ...(fallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
        },
        body: JSON.stringify(body),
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
          const payload = line.slice(5).trim();
          if (!payload) continue;
          try {
            const parsed = JSON.parse(payload);
            if (parsed.type === 'message_start') {
              servedBy = parsed.message?.model ?? servedBy;
              if (parsed.message?.usage) {
                inputTokens = Number(parsed.message.usage.input_tokens ?? 0);
                hasMeasuredUsage = true;
              }
            } else if (parsed.type === 'message_delta') {
              if (parsed.usage) {
                outputTokens = Number(parsed.usage.output_tokens ?? outputTokens);
                hasMeasuredUsage = true;
              }
              if (parsed.delta?.stop_reason === 'refusal') {
                failure = new HttpStatusError(0, 'Claude declined to answer this request.');
              }
            } else if (parsed.type === 'error') {
              const status = parsed.error?.type === 'overloaded_error' ? 529 : 500;
              failure = new HttpStatusError(status, parsed.error?.message ?? 'Claude stream error');
            } else if (parsed.type === 'content_block_delta' && parsed.delta?.type === 'text_delta') {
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

    if (failure) throw failure;

    return {
      text: fullText,
      modelUsed: servedBy,
      usage: hasMeasuredUsage ? { inputTokens, outputTokens, measured: true } : undefined,
    };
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
              source: { type: 'base64', media_type: att.mimeType, data: att.dataBase64 },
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
        // Room for the thinking that current models do before the few lines of JSON
        max_tokens: 2000,
        ...(claudeVersion(model) >= 4.6 && !/haiku-4/.test(model)
          ? { output_config: { effort: 'low' } }
          : {}),
        system: 'Return ONLY raw JSON without markdown fences.',
        messages: [{ role: 'user', content: userContent }],
      }),
      timeoutMs: 9000,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new HttpStatusError(res.status, res.body);
    }
    const parsed = JSON.parse(res.body);
    const blocks: Array<{ type?: string; text?: string }> = parsed?.content ?? [];
    return blocks.find((b) => b.type === 'text')?.text ?? '{}';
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
