import { describe, expect, it } from 'vitest';
import { wordBounds } from '../penSelection';

describe('wordBounds', () => {
  const at = (text: string, offset: number) => text.slice(...wordBounds(text, offset));

  it('finds the whole word in Hebrew and English', () => {
    expect(at('חשבון דיפרנציאלי קשה', 9)).toBe('דיפרנציאלי');
    expect(at('the chain rule', 6)).toBe('chain');
  });

  it('works at the edges and keeps Hebrew abbreviations together', () => {
    expect(at('חדו"א 2', 0)).toBe('חדו"א');
    expect(at('סוף', 3)).toBe('סוף');
    expect(at('a - b', 2)).toBe('');
  });
});
