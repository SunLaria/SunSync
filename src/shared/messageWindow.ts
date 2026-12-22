/**
 * Which part of a long conversation is on screen.
 *
 * A chat of 200 answers holds over 100,000 page elements (thousands of formulas), and building
 * and painting all of them made opening it slow and scrolling it heavy. Only the latest messages
 * are built at first; older ones are added a few at a time as the reader scrolls towards them.
 * `start` counts from the beginning of the conversation, so new messages arriving at the end
 * never move it.
 */

/** Messages built when a conversation opens. */
export const INITIAL_MESSAGES = 24;
/** Older messages added at once when the reader gets close to the top. */
export const EARLIER_STEP = 20;
/** Older messages built per piece in the background while the app is idle (about a tenth of a second). */
export const BACKGROUND_STEP = 6;

/** First message to build for a conversation that has `total` messages. */
export function initialStart(total: number): number {
  return Math.max(0, total - INITIAL_MESSAGES);
}

/** Start after adding one more step of older messages. */
export function earlierStart(start: number, step: number = EARLIER_STEP): number {
  return Math.max(0, start - step);
}

/** Longest the main thread should be held by one piece of the background build. */
export const TARGET_CHUNK_MS = 60;
/** Most messages in one piece, however fast the device. */
export const MAX_BACKGROUND_STEP = 10;

/**
 * Size of the next background piece from how long the last one took, so a slow phone builds a
 * message or two at a time while a fast PC builds several.
 */
export function nextBackgroundStep(elapsedMs: number, added: number): number {
  if (added <= 0) return BACKGROUND_STEP;
  const perMessage = Math.max(1, elapsedMs) / added;
  return Math.min(MAX_BACKGROUND_STEP, Math.max(1, Math.floor(TARGET_CHUNK_MS / perMessage)));
}

/** A jump of more than this many messages at once is a conversation being loaded, not a chat growing. */
export const LOAD_JUMP = 8;

/**
 * The phone picks a conversation first and gets its messages from the PC a moment later, so the
 * window was decided while the list was still empty. When the whole conversation then arrives in
 * one go into a window that shows everything, start from its latest messages instead.
 */
export function startAfterLoad(start: number, previousTotal: number, total: number): number {
  if (start === 0 && total - previousTotal > LOAD_JUMP && total > INITIAL_MESSAGES) {
    return initialStart(total);
  }
  return start;
}

/** The built messages are too short to scroll through, so older ones are needed to fill the screen. */
export function needsMoreToFill(start: number, clientHeight: number, scrollHeight: number): boolean {
  return start > 0 && clientHeight > 0 && scrollHeight < clientHeight * 2.5;
}

/** Within this many screens of the top, the background build keeps going even while the reader scrolls. */
export const HURRY_SCREENS = 8;

/** The reader is close enough to the top of what is built that the build must not wait for a pause. */
export function isNearBuiltTop(scrollTop: number, clientHeight: number): boolean {
  return clientHeight > 0 && scrollTop < clientHeight * HURRY_SCREENS;
}

/**
 * While the reader scrolls: older messages are needed within six screens of the top.
 * The background build normally stays well ahead; this is for a fast flick right after opening.
 * Not used right after a conversation opens, when the view has not been placed yet and sits at the top.
 */
export function needsEarlier(
  start: number,
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number
): boolean {
  if (start <= 0 || clientHeight <= 0) return false;
  return scrollTop < clientHeight * 6 || needsMoreToFill(start, clientHeight, scrollHeight);
}
