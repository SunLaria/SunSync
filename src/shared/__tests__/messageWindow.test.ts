import { describe, expect, it } from 'vitest';
import {
  BACKGROUND_STEP,
  EARLIER_STEP,
  INITIAL_MESSAGES,
  earlierStart,
  initialStart,
  needsEarlier,
  needsMoreToFill,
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
    expect(needsEarlier(100, 2399, 600, 12000)).toBe(true);
    expect(needsEarlier(100, 2401, 600, 12000)).toBe(false);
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

  it('never asks when everything is already built or there is no room yet', () => {
    expect(needsEarlier(0, 0, 600, 100)).toBe(false);
    expect(needsEarlier(50, 0, 0, 0)).toBe(false);
  });
});
