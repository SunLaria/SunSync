import { describe, expect, it } from 'vitest';
import {
  classifyFailureCategory,
  estimateCostUsd,
  estimateTokens,
  evaluateBudgetStatus,
  summarizeUsage,
  type UsageEntry,
} from '../usageTracker';
import { localizeModelBadge, modelSupportsThinking } from '../types';

describe('AI local usage tracker & failure classifier', () => {
  it('estimates token counts for Hebrew and English text without over- or under-counting zero', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('   ')).toBe(0);
    expect(estimateTokens('Explain Dijkstra algorithm')).toBeGreaterThan(0);
    expect(estimateTokens('הסבר על אלגוריתם דייקסטרה')).toBeGreaterThan(0);
  });

  it('estimates zero cost for local and free models and positive cost for known cloud models', () => {
    expect(estimateCostUsd('ollama', 'llava:latest', 1000, 1000)).toBe(0);
    expect(estimateCostUsd('lmstudio', 'qwen2.5-vl', 1000, 1000)).toBe(0);
    expect(estimateCostUsd('openrouter', 'openrouter/free', 50_000, 10_000)).toBe(0);

    const flashCost = estimateCostUsd('gemini_apikey', 'gemini-3.6-flash', 1_000_000, 1_000_000);
    expect(flashCost).toBeCloseTo(1.5, 4);
  });

  it('classifies HTTP and transport errors deterministically', () => {
    expect(classifyFailureCategory(401, 'API_KEY_INVALID')).toBe('auth');
    expect(classifyFailureCategory(429, 'RESOURCE_EXHAUSTED quota exceeded')).toBe('quota');
    expect(classifyFailureCategory(429, 'Rate limit exceeded')).toBe('rate_limit');
    expect(classifyFailureCategory(0, 'Request aborted by user')).toBe('cancelled');
    expect(classifyFailureCategory(0, 'Stream stalled timeout')).toBe('timeout');
    expect(classifyFailureCategory(503, 'Service unavailable')).toBe('unavailable');
    expect(classifyFailureCategory(0, 'Network fetch failed')).toBe('network');
  });

  it('aggregates daily and monthly usage summary accurately', () => {
    const now = new Date(2026, 11, 15, 14, 0, 0).getTime();
    const yesterday = new Date(2026, 11, 14, 10, 0, 0).getTime();

    const entries: UsageEntry[] = [
      {
        timestamp: now - 1000,
        providerId: 'gemini_apikey',
        model: 'gemini-3.6-flash',
        latencyMs: 850,
        measured: false,
        inputTokens: 2000,
        outputTokens: 500,
        estimatedCostUsd: 0.0012,
        failureCategory: 'none',
      },
      {
        timestamp: now - 500,
        providerId: 'openai',
        model: 'gpt-4o',
        latencyMs: 300,
        measured: false,
        inputTokens: 100,
        outputTokens: 0,
        estimatedCostUsd: 0,
        failureCategory: 'auth',
      },
      {
        timestamp: yesterday,
        providerId: 'gemini_apikey',
        model: 'gemini-3.6-flash',
        latencyMs: 700,
        measured: false,
        inputTokens: 1000,
        outputTokens: 250,
        estimatedCostUsd: 0.0006,
        failureCategory: 'none',
      },
    ];

    const summary = summarizeUsage(entries, now);
    expect(summary.todayRequests).toBe(2);
    expect(summary.monthRequests).toBe(3);
    expect(summary.recentFailures).toBe(1);
    expect(summary.totalEstimatedInputTokens).toBe(3100);
    expect(summary.totalEstimatedOutputTokens).toBe(750);
    expect(summary.todayEstimatedCostUsd).toBeCloseTo(0.0012, 4);
    expect(summary.monthEstimatedCostUsd).toBeCloseTo(0.0018, 4);
  });

  it('evaluates local monthly budget cap warning and hard-stop states accurately', () => {
    const now = new Date(2026, 11, 15, 14, 0, 0).getTime();
    const summary = summarizeUsage(
      [
        {
          timestamp: now,
          providerId: 'gemini_apikey',
          model: 'gemini-4-carbon',
          latencyMs: 900,
          measured: true,
          inputTokens: 100_000,
          outputTokens: 50_000,
          estimatedCostUsd: 8.5,
          failureCategory: 'none',
        },
      ],
      now
    );

    const warn = evaluateBudgetStatus(summary, {
      budgetCapEnabled: true,
      monthlyBudgetUsd: 10,
      budgetWarnPercent: 80,
      budgetHardStop: true,
    });
    expect(warn.isWarning).toBe(true);
    expect(warn.isExceeded).toBe(false);
    expect(warn.shouldBlock).toBe(false);
    expect(warn.remainingUsd).toBeCloseTo(1.5, 3);

    const exceeded = evaluateBudgetStatus(summary, {
      budgetCapEnabled: true,
      monthlyBudgetUsd: 5,
      budgetWarnPercent: 80,
      budgetHardStop: true,
    });
    expect(exceeded.isExceeded).toBe(true);
    expect(exceeded.shouldBlock).toBe(true);
    expect(exceeded.remainingUsd).toBe(0);
  });

  it('localizes model badges from Hebrew to English cleanly', () => {
    expect(localizeModelBadge('#1 הכי חזק', 'en')).toBe('#1 Flagship');
    expect(localizeModelBadge('#2 חכם', 'en')).toBe('#2 Smart');
    expect(localizeModelBadge('#3 מהיר', 'en')).toBe('#3 Fast');
    expect(localizeModelBadge('#6 קל', 'en')).toBe('#6 Light');
    expect(localizeModelBadge('חינם', 'en')).toBe('Free');
    expect(localizeModelBadge('#6 קל', 'he')).toBe('#6 קל');
  });

  it('detects thinking-capable models across providers', () => {
    expect(modelSupportsThinking('gemini_apikey', 'gemini-4-carbon')).toBe(true);
    expect(modelSupportsThinking('gemini_apikey', 'gemini-2.5-pro')).toBe(true);
    expect(modelSupportsThinking('gemini_apikey', 'gemini-2.0-flash')).toBe(false);
    expect(modelSupportsThinking('openai', 'o3-mini')).toBe(true);
    expect(modelSupportsThinking('openai', 'gpt-4o')).toBe(false);
    expect(modelSupportsThinking('anthropic', 'claude-3-7-sonnet-latest')).toBe(true);
    expect(modelSupportsThinking('deepseek', 'deepseek-reasoner')).toBe(true);
    expect(modelSupportsThinking('ollama', 'gemma3:12b')).toBe(false);
  });
});
