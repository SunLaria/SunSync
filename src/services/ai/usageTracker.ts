import type { ProviderId } from '@shared/types';
import { tauriApi } from '@/lib/tauri';

export type FailureCategory =
  | 'none'
  | 'auth'
  | 'rate_limit'
  | 'quota'
  | 'timeout'
  | 'unavailable'
  | 'network'
  | 'cancelled'
  | 'unknown';

export interface UsageEntry {
  timestamp: number;
  providerId: ProviderId;
  model: string;
  latencyMs: number;
  /** True when token counts came from provider metadata; false when locally estimated */
  measured: boolean;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  failureCategory: FailureCategory;
}

export interface UsageSummary {
  todayRequests: number;
  todayEstimatedCostUsd: number;
  monthRequests: number;
  monthEstimatedCostUsd: number;
  totalEstimatedInputTokens: number;
  totalEstimatedOutputTokens: number;
  recentFailures: number;
}

const USAGE_STORAGE_KEY = 'ai_usage_v1';
const MAX_STORED_ENTRIES = 300;

/** Approximate per-1M token pricing (USD) used ONLY for local budget estimates. Local & free models = 0. */
const MODEL_PRICING_PER_1M: Array<{ match: RegExp; input: number; output: number }> = [
  { match: /:free$|openrouter\/free/i, input: 0, output: 0 },
  { match: /flash-lite|\bnano\b|haiku|-mini\b|\bmini\b/i, input: 0.15, output: 0.6 },
  { match: /flash|hydrogen|deepseek-chat/i, input: 0.3, output: 1.2 },
  { match: /gpt-4o|sonnet|neon|deepseek-reasoner/i, input: 3.0, output: 12.0 },
  { match: /carbon|opus|pro/i, input: 5.0, output: 20.0 },
];

export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  // Hebrew/Unicode characters average ~2.5 chars per token, English ~4 -> conservative ~3.2 chars/token
  return Math.max(1, Math.ceil(trimmed.length / 3.2));
}

export function estimateCostUsd(
  providerId: ProviderId,
  model: string,
  inputTokens: number,
  outputTokens: number
): number {
  if (providerId === 'ollama' || providerId === 'lmstudio') return 0;
  const pricing = MODEL_PRICING_PER_1M.find((p) => p.match.test(model));
  if (!pricing) return 0;
  const cost = (inputTokens * pricing.input + outputTokens * pricing.output) / 1_000_000;
  return Number(cost.toFixed(6));
}

export function classifyFailureCategory(status: number, message: string): FailureCategory {
  const lower = message.toLowerCase();
  if (lower.includes('cancel') || lower.includes('abort')) return 'cancelled';
  if (status === 401 || lower.includes('api_key_invalid') || lower.includes('invalid api key')) {
    return 'auth';
  }
  if (status === 429 && (lower.includes('quota') || lower.includes('resource_exhausted'))) {
    return 'quota';
  }
  if (status === 429 || lower.includes('rate limit')) return 'rate_limit';
  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('stalled')) {
    return 'timeout';
  }
  if ([403, 404, 500, 502, 503, 504, 529].includes(status)) return 'unavailable';
  if (lower.includes('network') || lower.includes('fetch')) return 'network';
  return 'unknown';
}

export async function loadUsageEntries(): Promise<UsageEntry[]> {
  try {
    const raw = await tauriApi.dbGetSetting(USAGE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as UsageEntry[]) : [];
  } catch {
    return [];
  }
}

export async function recordUsageEntry(entry: UsageEntry): Promise<void> {
  try {
    const existing = await loadUsageEntries();
    const next = [...existing, entry].slice(-MAX_STORED_ENTRIES);
    await tauriApi.dbSetSetting(USAGE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // non-fatal telemetry failure
  }
}

export function summarizeUsage(entries: UsageEntry[], nowMs = Date.now()): UsageSummary {
  const now = new Date(nowMs);
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  let todayRequests = 0;
  let todayEstimatedCostUsd = 0;
  let monthRequests = 0;
  let monthEstimatedCostUsd = 0;
  let totalEstimatedInputTokens = 0;
  let totalEstimatedOutputTokens = 0;
  let recentFailures = 0;

  for (const e of entries) {
    totalEstimatedInputTokens += e.inputTokens;
    totalEstimatedOutputTokens += e.outputTokens;
    if (e.timestamp >= startOfDay) {
      todayRequests += 1;
      todayEstimatedCostUsd += e.estimatedCostUsd;
      if (e.failureCategory !== 'none' && e.failureCategory !== 'cancelled') {
        recentFailures += 1;
      }
    }
    if (e.timestamp >= startOfMonth) {
      monthRequests += 1;
      monthEstimatedCostUsd += e.estimatedCostUsd;
    }
  }

  return {
    todayRequests,
    todayEstimatedCostUsd: Number(todayEstimatedCostUsd.toFixed(4)),
    monthRequests,
    monthEstimatedCostUsd: Number(monthEstimatedCostUsd.toFixed(4)),
    totalEstimatedInputTokens,
    totalEstimatedOutputTokens,
    recentFailures,
  };
}
