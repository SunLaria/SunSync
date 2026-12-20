import type { AppSettings, ProviderId } from '@shared/types';
import { AnthropicProvider } from './anthropic';
import { CliProvider } from './cliProvider';
import { GeminiProvider } from './gemini';
import {
  discoverModelsForProvider,
  getEffectiveModels,
  type DynamicModelMap,
} from './modelDiscovery';
import { OpenAICompatibleProvider } from './openai';
import { HttpStatusError } from './transport';
import {
  isRetryableModelFailure,
  PROVIDER_CATALOG,
  type AICompletionResult,
  type AIProvider,
  type AIStreamRequest,
  type ModelOption,
} from './types';

export function createAIProvider(providerId: ProviderId, settings: AppSettings): AIProvider {
  switch (providerId) {
    case 'gemini_oauth':
      return new GeminiProvider('oauth', settings.googleOAuthClientId);
    case 'gemini_apikey':
      return new GeminiProvider('apikey');
    case 'openai':
      return new OpenAICompatibleProvider({
        id: 'openai',
        baseUrl: 'https://api.openai.com',
        secretKey: 'openai_api_key',
      });
    case 'anthropic':
      return new AnthropicProvider();
    case 'openrouter':
      return new OpenAICompatibleProvider({
        id: 'openrouter',
        baseUrl: 'https://openrouter.ai/api',
        secretKey: 'openrouter_api_key',
        extraHeaders: {
          'HTTP-Referer': 'https://github.com/SunLaria/SunSync',
          'X-Title': 'SunSync',
        },
      });
    case 'deepseek':
      return new OpenAICompatibleProvider({
        id: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        secretKey: 'deepseek_api_key',
      });
    case 'ollama':
      return new OpenAICompatibleProvider({
        id: 'ollama',
        baseUrl: settings.ollamaBaseUrl || 'http://127.0.0.1:11434',
      });
    case 'claude_cli':
      return new CliProvider('claude_cli', 'claude');
    case 'codex_cli':
      return new CliProvider('codex_cli', 'codex');
    case 'gemini_cli':
      return new CliProvider('gemini_cli', 'agy');
    case 'lmstudio':
      return new OpenAICompatibleProvider({
        id: 'lmstudio',
        baseUrl: settings.lmStudioBaseUrl || 'http://127.0.0.1:1234',
      });
  }
}

export interface PriorityTestResult {
  ok: boolean;
  cancelled?: boolean;
  selectedModel?: string;
  selectedLabel?: string;
  workingModels?: string[];
  unavailableModels?: string[];
  discoveredModels?: ModelOption[];
  skippedCount: number;
  /** Every probe failed with 429: the key is valid but its quota is exhausted right now. */
  quotaOnly?: boolean;
  message: string;
}

/**
 * Fetches the latest live priority-ranked models for the provider, then walks from
 * strongest (#1) down to simplest (#N) until a working model responds cleanly.
 * Each model probe has a strict 6-second timeout, and `signal` cancels instantaneously.
 */
export async function findBestWorkingModel(params: {
  providerId: ProviderId;
  settings: AppSettings;
  dynamicModels?: DynamicModelMap;
  preferredFirstModel?: string;
  signal?: AbortSignal;
  onProgress?: (info: { modelId: string; label: string; index: number; total: number }) => void;
}): Promise<PriorityTestResult> {
  const { providerId, settings, dynamicModels, preferredFirstModel, signal, onProgress } = params;
  const provider = createAIProvider(providerId, settings);
  const meta = PROVIDER_CATALOG[providerId];
  const isHe = settings.language === 'he';

  const cancelledResult = (): PriorityTestResult => ({
    ok: false,
    cancelled: true,
    skippedCount: 0,
    message: isHe ? 'הבדיקה בוטלה.' : 'Connection test cancelled.',
  });

  if (signal?.aborted) return cancelledResult();

  let liveDiscovered: ModelOption[] = [];
  try {
    liveDiscovered = await discoverModelsForProvider(providerId, settings, signal);
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return cancelledResult();
  }

  if (signal?.aborted) return cancelledResult();

  const baseList =
    liveDiscovered.length > 0
      ? liveDiscovered
      : getEffectiveModels(providerId, dynamicModels);

  const ordered: Array<{ id: string; label: string }> = [];
  const pushUnique = (id: string, label?: string) => {
    if (!id || ordered.length >= 16 || ordered.some((x) => x.id === id)) return;
    const found = baseList.find((m) => m.id === id) ?? meta.models.find((m) => m.id === id);
    ordered.push({ id, label: label || found?.label || id });
  };

  if (preferredFirstModel) {
    pushUnique(preferredFirstModel);
  }
  for (const m of baseList) {
    pushUnique(m.id, m.label);
  }
  for (const m of meta.models) {
    pushUnique(m.id, m.label);
  }

  const shortReason = (status?: number, msg?: string): string => {
    if (status === 429) return isHe ? '429 מכסה' : '429 quota';
    if (status === 503) return isHe ? '503 עומס' : '503 busy';
    if (status === 404) return isHe ? '404 לא זמין' : '404 unavailable';
    if (status === 403) return isHe ? '403 חסום' : '403 forbidden';
    if (status) return `HTTP ${status}`;
    if (msg?.includes('TIMEOUT')) return 'timeout';
    return (msg || (isHe ? 'שגיאה' : 'error')).slice(0, 36);
  };

  // For local servers (Ollama / LM Studio), only probe once
  if (meta.isLocal) {
    const first = ordered[0];
    onProgress?.({ modelId: first.id, label: first.label, index: 1, total: 1 });
    try {
      const res = await provider.testConnection(first.id, signal);
      if (res.ok) {
        return {
          ok: true,
          selectedModel: first.id,
          selectedLabel: first.label,
          discoveredModels: liveDiscovered.length > 0 ? liveDiscovered : undefined,
          skippedCount: 0,
          message: isHe
            ? `שרת מקומי (${providerId}) זמין ופעיל!`
            : `Local server (${providerId}) is ready!`,
        };
      }
      return {
        ok: false,
        skippedCount: 0,
        message: isHe
          ? `השרת המקומי לא הגיב (${res.message})`
          : res.message,
      };
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return cancelledResult();
      return { ok: false, skippedCount: 0, message: e instanceof Error ? e.message : String(e) };
    }
  }

  // Test in parallel batches of 3 in strict priority order (#1-#3, then #4-#6, etc.)
  // so checking even 12+ models (including flash-lite) finishes 3x faster while always
  // picking the highest-priority model that succeeded!
  const BATCH_SIZE = 3;
  const failures: string[] = [];
  const failureStatuses: Array<number | undefined> = [];
  const unavailableModels: string[] = [];
  let skippedCount = 0;

  for (let start = 0; start < ordered.length; start += BATCH_SIZE) {
    if (signal?.aborted) return cancelledResult();

    const batch = ordered.slice(start, start + BATCH_SIZE);
    const batchLabels = batch.map((b) => b.label).join(' / ');
    onProgress?.({
      modelId: batch[0].id,
      label: batchLabels,
      index: Math.min(start + batch.length, ordered.length),
      total: ordered.length,
    });

    const batchResults = await Promise.all(
      batch.map(async (cand) => {
        try {
          const res = await provider.testConnection(cand.id, signal);
          return { cand, res, aborted: false };
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') {
            return { cand, res: { ok: false, message: 'ABORTED' }, aborted: true };
          }
          return {
            cand,
            res: { ok: false, message: e instanceof Error ? e.message : String(e) },
            aborted: false,
          };
        }
      })
    );

    if (signal?.aborted || batchResults.some((r) => r.aborted)) {
      return cancelledResult();
    }

    // Fail fast if any probe confirmed an invalid API key
    const authErr = batchResults.find((r) => r.res.isAuthError);
    if (authErr) {
      return {
        ok: false,
        skippedCount,
        message: isHe
          ? `מפתח ה-API או ההרשאה אינם תקינים (${authErr.res.message})`
          : `Invalid API key or credentials (${authErr.res.message})`,
      };
    }

    // Collect every working model in this batch and record unavailable ones
    const workingInBatch = batchResults.filter((item) => item.res.ok);
    for (const item of batchResults) {
      if (!item.res.ok) {
        unavailableModels.push(item.cand.id);
      }
    }

    if (workingInBatch.length > 0) {
      const winner = workingInBatch[0];
      // Count skipped models that appeared strictly before the winning model in priority order
      for (const item of batchResults) {
        if (item.cand.id === winner.cand.id) break;
        if (!item.res.ok) {
          skippedCount++;
          failures.push(`${item.cand.label}: ${shortReason(item.res.status, item.res.message)}`);
          failureStatuses.push(item.res.status);
        }
      }

      const msg =
        skippedCount > 0
          ? isHe
            ? `נמצא מודל זמין: ${winner.cand.label} (דולגו ${skippedCount} מודלים עמוסים/מוגבלים)`
            : `Connected to ${winner.cand.label} (skipped ${skippedCount} busy/restricted models)`
          : isHe
            ? `מחובר בהצלחה ל-${winner.cand.label}`
            : `Connected to ${winner.cand.label}`;

      return {
        ok: true,
        selectedModel: winner.cand.id,
        selectedLabel: winner.cand.label,
        workingModels: workingInBatch.map((w) => w.cand.id),
        unavailableModels,
        discoveredModels: liveDiscovered.length > 0 ? liveDiscovered : undefined,
        skippedCount,
        message: msg,
      };
    }

    for (const item of batchResults) {
      skippedCount++;
      failures.push(`${item.cand.label}: ${shortReason(item.res.status, item.res.message)}`);
      failureStatuses.push(item.res.status);
    }
  }

  return {
    ok: false,
    quotaOnly: failureStatuses.length > 0 && failureStatuses.every((st) => st === 429),
    unavailableModels,
    discoveredModels: liveDiscovered.length > 0 ? liveDiscovered : undefined,
    skippedCount,
    message: isHe
      ? `כל ${ordered.length} המודלים נכשלו כרגע (${failures.slice(0, 4).join(' · ')})`
      : `All ${ordered.length} models failed (${failures.slice(0, 4).join(' · ')})`,
  };
}

/**
 * Universal streaming wrapper that walks down the provider's live priority model list
 * (putting verified working models right after the requested model!) whenever the active
 * model hits 503/429/404/403/529 or TTFB timeout.
 */
export async function streamWithPriorityFallback(
  providerId: ProviderId,
  settings: AppSettings,
  req: AIStreamRequest,
  dynamicModels?: DynamicModelMap,
  opts?: {
    verifiedModels?: string[];
    unavailableModels?: string[];
    onModelVerified?: (modelId: string) => void;
    onModelUnavailable?: (modelId: string) => void;
  }
): Promise<AICompletionResult> {
  const provider = createAIProvider(providerId, settings);
  // A local model may need a minute to load; switching to another one would only reload again.
  // Subscription CLIs never hop between models either: a quota error is the account's state,
  // not a broken model, so it is shown as is and no model is ever marked "unavailable".
  if (PROVIDER_CATALOG[providerId].isLocal || PROVIDER_CATALOG[providerId].cli) {
    return provider.streamChat({ ...req, timeoutMs: 180_000 });
  }
  const models = getEffectiveModels(providerId, dynamicModels);
  const verifiedSet = new Set(opts?.verifiedModels ?? []);
  const unavailableSet = new Set(opts?.unavailableModels ?? []);

  // Smart fallback priority:
  // 1) User's requested model
  // 2) Already-verified working models (jumps straight to working Flash in 1 hop!)
  // 3) Remaining untested models in priority order
  // 4) Previously unavailable models as absolute last resort
  const priorityIds: string[] = [];
  const pushUnique = (id: string) => {
    if (id && !priorityIds.includes(id)) priorityIds.push(id);
  };

  pushUnique(req.model);
  for (const id of opts?.verifiedModels ?? []) {
    pushUnique(id);
  }
  for (const m of models) {
    if (!unavailableSet.has(m.id) && !verifiedSet.has(m.id)) {
      pushUnique(m.id);
    }
  }
  for (const m of models) {
    if (unavailableSet.has(m.id)) {
      pushUnique(m.id);
    }
  }

  let lastError: unknown;
  let stallRetriedCurrent = false;
  for (let i = 0; i < priorityIds.length; i++) {
    const model = priorityIds[i];
    const hasMoreFallbacks = i < priorityIds.length - 1;
    if (i > 0 && !stallRetriedCurrent) {
      req.onModelFallback?.(priorityIds[i - 1], model);
    }
    let attemptProducedTokens = false;
    try {
      const result = await provider.streamChat({
        ...req,
        model,
        onToken: (delta) => {
          if (delta) attemptProducedTokens = true;
          req.onToken(delta);
        },
        // Fast 16s TTFB timeout when fallback models remain so a hung/throttled model
        // rapidly switches to a working Flash model instead of hanging 90 seconds!
        timeoutMs: hasMoreFallbacks ? 16_000 : 55_000,
      });
      opts?.onModelVerified?.(result.modelUsed);
      return result;
    } catch (err) {
      lastError = err;
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      const errStatus = err instanceof HttpStatusError ? err.status : 0;
      const errMsg = err instanceof Error ? err.message : String(err);
      const isMidStreamStall =
        attemptProducedTokens &&
        (errMsg.toLowerCase().includes('stalled') ||
          errMsg.toLowerCase().includes('timeout') ||
          errMsg.toLowerCase().includes('network') ||
          errMsg.toLowerCase().includes('stream read error'));

      // If a working model started answering and stalled mid-stream, automatically retry ONCE
      // cleanly on the same model before falling back so the user never has to click Retry manually!
      if (isMidStreamStall && !stallRetriedCurrent) {
        stallRetriedCurrent = true;
        req.onModelFallback?.(model, model);
        i -= 1; // re-run the exact same model once with clean reset
        continue;
      }
      stallRetriedCurrent = false;

      const canRetry = isRetryableModelFailure(errStatus, errMsg);
      if (canRetry) {
        if (!attemptProducedTokens) {
          opts?.onModelUnavailable?.(model);
        }
        if (hasMoreFallbacks) {
          continue;
        }
      }
      throw err;
    }
  }

  throw lastError ?? new Error('AI streaming failed across all priority models');
}
