import { describe, expect, it } from 'vitest';
import {
  BACKGROUND_STEP,
  EARLIER_STEP,
  INITIAL_MESSAGES,
  earlierStart,
  initialStart,
  needsEarlier,
  isNearBuiltTop,
  MAX_BACKGROUND_STEP,
  needsMoreToFill,
  nextBackgroundStep,
  startAfterLoad,
} from '../messageWindow';

describe('messageWindow', () => {
  it('shows a short conversation whole', () => {
    expect(initialStart(0)).toBe(0);
    expect(initialStart(INITIAL_MESSAGES)).toBe(0);
    expect(initialStart(INITIAL_MESSAGES - 3)).toBe(0);
  });

  it('shows only the latest messages of a long one', () => {
    expect(initialStart(204)).toBe(204 - INITIAL_MESSAGES);
    expect(initialStart(INITIAL_MESSAGES + 1)).toBe(1);
  });

  it('adds one step of older messages and stops at the first message', () => {
    expect(earlierStart(100)).toBe(100 - EARLIER_STEP);
    expect(earlierStart(5)).toBe(0);
    expect(earlierStart(0)).toBe(0);
  });

  it('can take a smaller step for the background build', () => {
    expect(earlierStart(100, BACKGROUND_STEP)).toBe(100 - BACKGROUND_STEP);
    expect(earlierStart(3, BACKGROUND_STEP)).toBe(0);
  });

  it('walks back to the very first message in finite steps', () => {
    let start = initialStart(204);
    let steps = 0;
    while (start > 0) {
      start = earlierStart(start);
      steps++;
      expect(steps).toBeLessThan(50);
    }
    expect(steps).toBe(Math.ceil((204 - INITIAL_MESSAGES) / EARLIER_STEP));
  });

  it('asks for older messages near the top, not far from it', () => {
    expect(needsEarlier(100, 100, 600, 12000)).toBe(true);
    expect(needsEarlier(100, 3599, 600, 12000)).toBe(true);
    expect(needsEarlier(100, 3601, 600, 12000)).toBe(false);
    expect(needsEarlier(100, 9000, 600, 12000)).toBe(false);
  });

  it('asks for older messages when what is built does not fill the screen', () => {
    expect(needsEarlier(100, 9000, 600, 1200)).toBe(true);
    expect(needsEarlier(100, 9000, 600, 1500)).toBe(false);
  });

  it('fills the screen without looking at where the view is scrolled', () => {
    expect(needsMoreToFill(100, 600, 1200)).toBe(true);
    expect(needsMoreToFill(100, 600, 1500)).toBe(false);
    expect(needsMoreToFill(0, 600, 100)).toBe(false);
    expect(needsMoreToFill(100, 0, 0)).toBe(false);
  });

  it('windows a conversation that arrives whole after it was opened empty', () => {
    expect(startAfterLoad(0, 0, 204)).toBe(204 - INITIAL_MESSAGES);
    expect(startAfterLoad(0, 3, 204)).toBe(204 - INITIAL_MESSAGES);
  });

  it('leaves a chat that grows message by message alone', () => {
    expect(startAfterLoad(0, 29, 30)).toBe(0);
    expect(startAfterLoad(0, 30, 32)).toBe(0);
    expect(startAfterLoad(0, 0, 2)).toBe(0);
  });

  it('does not touch a conversation that is already windowed or is short', () => {
    expect(startAfterLoad(180, 204, 260)).toBe(180);
    expect(startAfterLoad(0, 0, INITIAL_MESSAGES)).toBe(0);
    expect(startAfterLoad(0, 0, INITIAL_MESSAGES - 1)).toBe(0);
  });

  it('sizes the next background piece from how long the last one took', () => {
    // fast: capped
    expect(nextBackgroundStep(30, 6)).toBe(MAX_BACKGROUND_STEP);
    // about 100 ms for 6 messages -> three messages hold the thread for about 60 ms
    expect(nextBackgroundStep(100, 6)).toBe(3);
    // very slow phone: one message at a time
    expect(nextBackgroundStep(900, 6)).toBe(1);
    expect(nextBackgroundStep(5000, 2)).toBe(1);
  });

  it('keeps the default piece when nothing was added', () => {
    expect(nextBackgroundStep(100, 0)).toBe(BACKGROUND_STEP);
  });

  it('never asks when everything is already built or there is no room yet', () => {
    expect(needsEarlier(0, 0, 600, 100)).toBe(false);
    expect(needsEarlier(50, 0, 0, 0)).toBe(false);
  });

  it('builds without waiting for a pause within eight screens of the top', () => {
    expect(isNearBuiltTop(4700, 600)).toBe(true);
    expect(isNearBuiltTop(4900, 600)).toBe(false);
    expect(isNearBuiltTop(0, 0)).toBe(false);
  });
});
