import { describe, expect, it } from 'vitest';
import { applyEffortToModelId, getEffectiveModels } from '../modelDiscovery';

describe('model picker labels', () => {
  it('drops "(latest)" from the Claude CLI models', () => {
    const labels = getEffectiveModels('claude_cli').map((m) => m.label);
    expect(labels).toEqual(['Claude Opus', 'Claude Sonnet', 'Claude Haiku']);
  });

  it('folds Gemini CLI effort variants into one clean entry', () => {
    const models = getEffectiveModels('gemini_cli');
    expect(models.map((m) => m.label)).toEqual(['Gemini Hydrogen', 'Gemini Neon', 'Gemini Carbon']);
    expect(models[0].id).toBe('gemini-4-hydrogen-medium');
  });

  it('lets the thinking button choose the effort variant that exists', () => {
    getEffectiveModels('gemini_cli');
    expect(applyEffortToModelId('gemini-4-hydrogen-medium', 'low')).toBe('gemini-4-hydrogen-low');
    // no "high" variant is known, so the id stays untouched
    expect(applyEffortToModelId('gemini-4-hydrogen-medium', 'high')).toBe('gemini-4-hydrogen-medium');
    expect(applyEffortToModelId('gemini-4-neon-medium', 'auto')).toBe('gemini-4-neon-medium');
  });
});
