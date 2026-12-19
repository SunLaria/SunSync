import { isTauriRuntime, tauriApi, type StreamChunkEvent } from '@/lib/tauri';

export interface TransportRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  googleOAuthClientId?: string;
  timeoutMs?: number;
  /** Longest silence allowed between two chunks of a stream (default 16s). */
  idleTimeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Executes a CORS-free non-streaming HTTP request through Rust in Tauri,
 * with per-request timeout and instant AbortSignal cancellation support.
 */
export async function transportRequest(req: TransportRequest): Promise<{ status: number; body: string }> {
  if (req.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const raceWithAbort = <T>(promise: Promise<T>): Promise<T> => {
    if (!req.signal) return promise;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      if (req.signal!.aborted) {
        onAbort();
        return;
      }
      req.signal!.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (v) => {
          req.signal!.removeEventListener('abort', onAbort);
          resolve(v);
        },
        (e) => {
          req.signal!.removeEventListener('abort', onAbort);
          reject(e);
        }
      );
    });
  };

  if (isTauriRuntime()) {
    return raceWithAbort(
      tauriApi.aiProxyRequest({
        requestId: crypto.randomUUID(),
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: req.body,
        googleOAuthClientId: req.googleOAuthClientId,
        timeoutMs: req.timeoutMs,
      })
    );
  }

  // Dev preview fallback with timeout + abort
  const resolveLocal = (s: string) =>
    s.replace(/\{\{SECRET:([^}]+)\}\}/g, (_, k: string) => localStorage.getItem(`dev_secret_${k}`) ?? '');
  const resolvedHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    resolvedHeaders[k] = resolveLocal(v);
  }
  const ac = new AbortController();
  const onOuterAbort = () => ac.abort();
  req.signal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = req.timeoutMs ? window.setTimeout(() => ac.abort(), req.timeoutMs) : null;
  try {
    const resp = await fetch(resolveLocal(req.url), {
      method: req.method,
      headers: resolvedHeaders,
      body: req.body,
      signal: ac.signal,
    });
    return { status: resp.status, body: await resp.text() };
  } finally {
    if (timer) window.clearTimeout(timer);
    req.signal?.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * Streams an SSE / NDJSON HTTP response through Rust (CORS-free, secrets injected in Rust).
 * Calls `onChunk` with raw text chunks as they arrive and resolves when complete.
 */
export async function transportStream(
  req: TransportRequest,
  onChunk: (text: string) => void
): Promise<{ status: number }> {
  if (!isTauriRuntime()) {
    const resolveLocal = (s: string) =>
      s.replace(/\{\{SECRET:([^}]+)\}\}/g, (_, k: string) => localStorage.getItem(`dev_secret_${k}`) ?? '');
    const resolvedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      resolvedHeaders[k] = resolveLocal(v);
    }
    const resp = await fetch(resolveLocal(req.url), {
      method: req.method,
      headers: resolvedHeaders,
      body: req.body,
      signal: req.signal,
    });
    if (!resp.ok) {
      const errText = await resp.text();
      throw new HttpStatusError(resp.status, errText);
    }
    const reader = resp.body?.getReader();
    if (!reader) return { status: resp.status };
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) onChunk(decoder.decode(value, { stream: true }));
    }
    return { status: resp.status };
  }

  const requestId = crypto.randomUUID();

  return new Promise<{ status: number }>((resolve, reject) => {
    let settled = false;
    let unlisten: (() => void) | null = null;
    let lastStatus = 200;
    let idleWatchdog: number | null = null;
    // A little longer than the backend's own limit, which should fire first
    const STREAM_STALL_WATCHDOG_MS = req.idleTimeoutMs ? req.idleTimeoutMs + 4_000 : 20_000;

    const clearWatchdog = () => {
      if (idleWatchdog !== null) {
        window.clearTimeout(idleWatchdog);
        idleWatchdog = null;
      }
    };

    const armMidStreamWatchdog = () => {
      clearWatchdog();
      idleWatchdog = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        tauriApi.aiProxyCancel(requestId).catch(() => {});
        cleanup();
        reject(new HttpStatusError(0, 'TIMEOUT: Stream stalled'));
      }, STREAM_STALL_WATCHDOG_MS);
    };

    const cleanup = () => {
      clearWatchdog();
      if (unlisten) {
        unlisten();
        unlisten = null;
      }
      if (req.signal) {
        req.signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      tauriApi.aiProxyCancel(requestId).catch(() => {});
      if (!settled) {
        settled = true;
        cleanup();
        reject(new DOMException('Aborted', 'AbortError'));
      }
    };

    if (req.signal) {
      if (req.signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      req.signal.addEventListener('abort', onAbort, { once: true });
    }

    tauriApi
      .listen<StreamChunkEvent>('ai-stream-chunk', (evt) => {
        if (evt.requestId !== requestId || settled) return;
        if (evt.status) lastStatus = evt.status;
        if (evt.chunk) {
          armMidStreamWatchdog();
          onChunk(evt.chunk);
        }
        if (evt.done) {
          settled = true;
          cleanup();
          if (evt.error === 'CANCELLED') {
            reject(new DOMException('Aborted', 'AbortError'));
          } else if (evt.error) {
            reject(new HttpStatusError(evt.status ?? 0, evt.error));
          } else {
            resolve({ status: lastStatus });
          }
        }
      })
      .then((unsub) => {
        if (settled || req.signal?.aborted) {
          unsub();
          if (!settled) {
            settled = true;
            cleanup();
            reject(new DOMException('Aborted', 'AbortError'));
          }
          return;
        }
        unlisten = unsub;
        return tauriApi.aiProxyStream({
          requestId,
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: req.body,
          googleOAuthClientId: req.googleOAuthClientId,
          timeoutMs: req.timeoutMs,
          idleTimeoutMs: req.idleTimeoutMs,
        });
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(err);
        }
      });
  });
}

export class HttpStatusError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'HttpStatusError';
  }
}
