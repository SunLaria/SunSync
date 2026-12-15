import { describe, expect, it, vi } from 'vitest';
import { scoreModelPriority } from '../modelDiscovery';
import { classifyCompletedExchange } from '../router';
import { isAuthFailure, isRetryableModelFailure, type AIProvider } from '../types';
import {
  classifyFailureCategory,
  estimateCostUsd,
  estimateTokens,
  summarizeUsage,
} from '../usageTracker';

describe('AI Error Classification & Retry Policy', () => {
  it('never retries authentication failures (401 or invalid key messages)', () => {
    expect(isAuthFailure(401, 'Unauthorized')).toBe(true);
    expect(isAuthFailure(400, '{"error":{"message":"API_KEY_INVALID"}}')).toBe(true);
    expect(isRetryableModelFailure(401, 'Unauthorized')).toBe(false);
    expect(isRetryableModelFailure(400, 'API key not valid')).toBe(false);
  });

  it('retries transient errors, quota/tier restrictions, and TTFB timeouts', () => {
    expect(isRetryableModelFailure(429, 'RESOURCE_EXHAUSTED')).toBe(true);
    expect(isRetryableModelFailure(503, 'Model overloaded')).toBe(true);
    expect(isRetryableModelFailure(404, 'Model not found')).toBe(true);
    expect(isRetryableModelFailure(403, 'Permission denied for tier')).toBe(true);
    expect(isRetryableModelFailure(0, 'TIMEOUT: AI provider took too long to respond')).toBe(true);
    expect(isRetryableModelFailure(0, 'TIMEOUT: Stream stalled')).toBe(true);
  });

  it('classifies failure categories deterministically', () => {
    expect(classifyFailureCategory(401, 'Invalid API key')).toBe('auth');
    expect(classifyFailureCategory(429, 'RESOURCE_EXHAUSTED quota exceeded')).toBe('quota');
    expect(classifyFailureCategory(429, 'Rate limit exceeded')).toBe('rate_limit');
    expect(classifyFailureCategory(0, 'TIMEOUT: Stream stalled')).toBe('timeout');
    expect(classifyFailureCategory(0, 'CANCELLED')).toBe('cancelled');
    expect(classifyFailureCategory(503, 'Service unavailable')).toBe('unavailable');
  });
});

describe('Model Priority Ranking', () => {
  it('ranks newer and higher-tier Gemini models above lighter tiers', () => {
    const carbon = scoreModelPriority('gemini_apikey', 'gemini-4-carbon');
    const neon = scoreModelPriority('gemini_apikey', 'gemini-4-neon');
    const flash = scoreModelPriority('gemini_apikey', 'gemini-3.6-flash');
    const lite = scoreModelPriority('gemini_apikey', 'gemini-3.5-flash-lite');
    expect(carbon).toBeGreaterThan(neon);
    expect(neon).toBeGreaterThan(flash);
    expect(flash).toBeGreaterThan(lite);
  });

  it('ranks Ollama vision models above same-size text-only models', () => {
    const vision = scoreModelPriority('ollama', 'qwen2.5vl:7b');
    const text = scoreModelPriority('ollama', 'llama3.2:7b');
    expect(vision).toBeGreaterThan(text);
  });
});

describe('Post-Completion Topic Router', () => {
  const makeMockProvider = (response: string): AIProvider => ({
    id: 'gemini_apikey',
    streamChat: vi.fn(),
    testConnection: vi.fn(),
    completeJSON: vi.fn().mockResolvedValue(response),
  });

  it('extracts valid JSON even when a model prepends prose or markdown fences', async () => {
    const provider = makeMockProvider(
      'Here is your classification:\n```json\n{"action":"create","title":"אינטגרל כפול","topic":"אינפי 2","summary":"חישוב בקואורדינטות פולריות"}\n```'
    );
    const decision = await classifyCompletedExchange({
      provider,
      model: 'gemini-3.6-flash',
      userPrompt: 'פתור את האינטגרל',
      assistantAnswer: 'נעבור לקואורדינטות פולריות עם יעקוביאן r...',
      language: 'he',
    });
    expect(decision.action).toBe('create');
    expect(decision.title).toBe('אינטגרל כפול');
    expect(decision.topic).toBe('אינפי 2');
  });

  it('gracefully falls back without throwing on malformed JSON', async () => {
    const provider = makeMockProvider('NOT VALID JSON AT ALL {{{');
    const decision = await classifyCompletedExchange({
      provider,
      model: 'gemini-3.6-flash',
      userPrompt: 'Explain Bayes theorem',
      assistantAnswer: 'Bayes theorem relates conditional probabilities...',
      language: 'en',
    });
    expect(decision.action).toBe('create');
    expect(decision.topic).toBe('General');
    expect(decision.title).toContain('Explain Bayes');
  });
});

describe('Local Usage & Cost Tracker', () => {
  it('calculates zero cost for local and free models and summarizes daily/monthly totals', () => {
    expect(estimateCostUsd('ollama', 'qwen2.5vl:7b', 5000, 2000)).toBe(0);
    expect(estimateCostUsd('openrouter', 'openrouter/free', 5000, 2000)).toBe(0);
    expect(estimateTokens('שלום עולם')).toBeGreaterThan(0);

    const now = Date.now();
    const summary = summarizeUsage(
      [
        {
          timestamp: now - 1000,
          providerId: 'gemini_apikey',
          model: 'gemini-3.6-flash',
          latencyMs: 920,
          measured: false,
          inputTokens: 1000,
          outputTokens: 500,
          estimatedCostUsd: 0.0009,
          failureCategory: 'none',
        },
        {
          timestamp: now - 2000,
          providerId: 'gemini_apikey',
          model: 'gemini-4-carbon',
          latencyMs: 500,
          measured: false,
          inputTokens: 500,
          outputTokens: 0,
          estimatedCostUsd: 0,
          failureCategory: 'quota',
        },
      ],
      now
    );

    expect(summary.todayRequests).toBe(2);
    expect(summary.recentFailures).toBe(1);
    expect(summary.todayEstimatedCostUsd).toBeCloseTo(0.0009, 4);
  });
});
