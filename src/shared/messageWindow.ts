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

/** The built messages are too short to scroll through, so older ones are needed to fill the screen. */
export function needsMoreToFill(start: number, clientHeight: number, scrollHeight: number): boolean {
  return start > 0 && clientHeight > 0 && scrollHeight < clientHeight * 2.5;
}

/**
 * While the reader scrolls: older messages are needed within four screens of the top.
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
  return scrollTop < clientHeight * 4 || needsMoreToFill(start, clientHeight, scrollHeight);
}
