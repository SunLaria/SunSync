import { describe, expect, it } from 'vitest';
import { claudeThinkingParams, claudeVersion, toAnthropicMessages } from '../anthropic';
import { scoreModelPriority } from '../modelDiscovery';
import { isReasoningModel } from '../openai';

describe('provider request shapes', () => {
  it('reads Claude generations from model ids', () => {
    expect(claudeVersion('claude-opus-5-5')).toBe(5.5);
    expect(claudeVersion('claude-sonnet-4-20250514')).toBe(4);
    expect(claudeVersion('claude-3-7-sonnet-latest')).toBe(3.7);
  });

  it('sends adaptive thinking with effort to new models and a budget only to old ones', () => {
    expect(claudeThinkingParams('claude-opus-5-5', 'high')).toEqual({
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: 'high' },
    });
    expect(claudeThinkingParams('claude-3-7-sonnet-latest', 'low')).toEqual({
      thinking: { type: 'enabled', budget_tokens: 1024 },
    });
    expect(claudeThinkingParams('claude-haiku-4-5', 'auto')).toEqual({});
  });

  it('never starts a conversation with the assistant or sends empty turns', () => {
    const out = toAnthropicMessages([
      { role: 'assistant', content: 'left over' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '' },
    ]);
    expect(out).toEqual([{ role: 'user', content: 'hi' }]);
  });

  it('knows the OpenAI reasoning families and ranks Opus above the pricier Fable', () => {
    expect(isReasoningModel('gpt-5.1')).toBe(true);
    expect(isReasoningModel('o3-mini')).toBe(true);
    expect(isReasoningModel('gpt-4o')).toBe(false);
    expect(scoreModelPriority('anthropic', 'claude-opus-5-5')).toBeGreaterThan(
      scoreModelPriority('anthropic', 'claude-fable-5-2')
    );
  });
});
