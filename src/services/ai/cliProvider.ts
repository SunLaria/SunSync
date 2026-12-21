import { isTauriRuntime, tauriApi, type StreamChunkEvent } from '@/lib/tauri';
import {
  trimToUserTurn,
  type AICompletionResult,
  type AIMessageInput,
  type AIProvider,
  type AIStreamRequest,
  type TestConnectionResult,
} from './types';
import { HttpStatusError } from './transport';
import { applyEffortToModelId } from './modelDiscovery';
import type { AttachmentRecord, ProviderId } from '@shared/types';

/** Flattens the chat into one transcript prompt (the CLI takes a single prompt, not a message list). */
function toTranscript(messages: AIMessageInput[]): { prompt: string; images: AttachmentRecord[] } {
  const turns = trimToUserTurn(messages);
  const images: AttachmentRecord[] = [];
  const parts: string[] = [];
  turns.forEach((m, i) => {
    const isLast = i === turns.length - 1;
    // Only the newest message carries images (older ones are summarised as text)
    const imgs = (m.attachments ?? []).filter((a) => a.mimeType.startsWith('image/'));
    if (isLast) images.push(...imgs);
    const note = !isLast && imgs.length ? '\n[An image was attached here]' : '';
    parts.push(`${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}${note}`);
  });
  if (turns.length === 1) return { prompt: turns[0].content, images };
  return {
    prompt: `${parts.join('\n\n')}\n\nReply to the last User message only, as the Assistant (no "Assistant:" prefix).`,
    images,
  };
}

async function runCli(
  params: {
    cli: CliName;
    model: string;
    systemPrompt: string;
    prompt: string;
    images: AttachmentRecord[];
    timeoutMs?: number;
    effort?: string;
    signal?: AbortSignal;
  },
  onText: (delta: string) => void
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new HttpStatusError(0, 'The Claude CLI provider is only available in the desktop app.');
  }
  if (params.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const requestId = crypto.randomUUID();
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let unlisten: (() => void) | null = null;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      unlisten?.();
      params.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => {
      tauriApi.aiProxyCancel(requestId).catch(() => {});
      finish(() => reject(new DOMException('Aborted', 'AbortError')));
    };
    params.signal?.addEventListener('abort', onAbort, { once: true });

    tauriApi
      .listen<StreamChunkEvent>('ai-stream-chunk', (evt) => {
        if (evt.requestId !== requestId || settled) return;
        if (evt.chunk) onText(evt.chunk);
        if (evt.done) {
          if (evt.error === 'CANCELLED') finish(() => reject(new DOMException('Aborted', 'AbortError')));
          else if (evt.error) finish(() => reject(new HttpStatusError(0, evt.error as string)));
          else finish(resolve);
        }
      })
      .then((unsub) => {
        if (settled) {
          unsub();
          return;
        }
        unlisten = unsub;
        return tauriApi.cliChatStream({
          requestId,
          cli: params.cli,
          model: params.model,
          systemPrompt: params.systemPrompt,
          prompt: params.prompt,
          images: params.images.map((a) => ({ mimeType: a.mimeType, dataBase64: a.dataBase64 })),
          timeoutMs: params.timeoutMs,
          effort: params.effort,
        });
      })
      .catch((err) => finish(() => reject(err instanceof Error ? err : new HttpStatusError(0, String(err)))));
  });
}

/** Thinking-button level for Claude/Codex; 'auto' leaves the CLI's own default. */
function cliEffort(level?: string): string | undefined {
  return level && level !== 'auto' ? level : undefined;
}

export type CliName = 'claude' | 'codex' | 'agy';

const CLI_LABEL: Record<CliName, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };

export class CliProvider implements AIProvider {
  constructor(
    public readonly id: ProviderId,
    private readonly cli: CliName
  ) {}

  async streamChat(req: AIStreamRequest): Promise<AICompletionResult> {
    const { prompt, images } = toTranscript(req.messages);
    let fullText = '';
    await runCli(
      {
        cli: this.cli,
        model: this.cli === 'agy' ? applyEffortToModelId(req.model, req.thinkingLevel) : req.model,
        systemPrompt: req.systemPrompt,
        prompt,
        images,
        timeoutMs: req.timeoutMs,
        effort: this.cli === 'agy' ? undefined : cliEffort(req.thinkingLevel),
        signal: req.signal,
      },
      (delta) => {
        fullText += delta;
        req.onToken(delta);
      }
    );
    return { text: fullText, modelUsed: req.model };
  }

  async completeJSON(prompt: string, model: string, attachments?: AttachmentRecord[]): Promise<string> {
    let text = '';
    await runCli(
      {
        cli: this.cli,
        model,
        systemPrompt: 'Reply with valid JSON only.',
        prompt,
        images: (attachments ?? []).filter((a) => a.mimeType.startsWith('image/')),
      },
      (d) => (text += d)
    );
    return text;
  }

  async testConnection(_model: string): Promise<TestConnectionResult> {
    const label = CLI_LABEL[this.cli];
    const status = await tauriApi.cliDetect(this.cli, true).catch(() => null);
    if (!status?.found) {
      return {
        ok: false,
        message: `${label} CLI not found. Install it and sign in once from a terminal. / ה-CLI של ${label} לא נמצא.`,
      };
    }
    if (status.loggedIn === false) {
      return {
        ok: false,
        message: `${label} CLI is not signed in. Sign in once from a terminal. / לא מחובר ל-${label}.`,
      };
    }
    return { ok: true, message: `${label} CLI ready${status.version ? ` (${status.version})` : ''}` };
  }
}
