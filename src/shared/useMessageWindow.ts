import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BACKGROUND_STEP,
  EARLIER_STEP,
  earlierStart,
  initialStart,
  isNearBuiltTop,
  needsEarlier,
  nextBackgroundStep,
  needsMoreToFill,
  startAfterLoad,
} from './messageWindow';

/**
 * Messages that are off screen are skipped by the browser (content-visibility) and counted at a
 * guessed height until they are first shown, so the page's length was wrong by thousands of pixels:
 * the view jumped when scrolling up, and "go to the latest" stopped short. Every newly built
 * message is therefore laid out once, right away, and its real height is kept as that guess.
 */
function sizeNewMessages(box: HTMLElement) {
  const nodes = Array.from(box.querySelectorAll<HTMLElement>('[data-msg-id]:not([data-sized])'));
  if (nodes.length === 0) return;
  for (const n of nodes) n.style.contentVisibility = 'visible';
  const heights = nodes.map((n) => n.offsetHeight); // one layout for all of them
  nodes.forEach((n, i) => {
    if (heights[i] > 0) n.style.containIntrinsicSize = `auto ${heights[i]}px`;
    n.style.contentVisibility = '';
    n.dataset.sized = '1';
  });
}

interface Options {
  /** The scrolling box that holds the messages. Every message element needs a `data-msg-id`. */
  scrollRef: React.RefObject<HTMLDivElement | null>;
  /** The open conversation; opening another one starts from its latest messages again. */
  convId: string | null;
  /** Number of messages in the open conversation. */
  total: number;
  /** True while an answer is being written: the background build waits. */
  paused: boolean;
}

/**
 * Builds a long conversation in pieces (see messageWindow.ts): the latest messages first, older
 * ones in the background and when the reader nears the top, always keeping what is on screen where
 * it is. Render `messages.slice(start)`; call `onScroll` from the box's scroll event.
 */
export function useMessageWindow({ scrollRef, convId, total, paused }: Options) {
  const [stored, setStored] = useState({ convId, start: initialStart(total) });
  // The number of messages at the previous commit tells a conversation that was just loaded whole
  // from one that grows by a message or two
  const previousTotalRef = useRef(total);
  const start = Math.min(
    startAfterLoad(
      stored.convId === convId ? stored.start : initialStart(total),
      previousTotalRef.current,
      total
    ),
    total
  );

  const anchorRef = useRef<{ id: string; top: number } | null>(null);
  // Where the reader was at the last scroll event
  const seenTopRef = useRef(0);
  const lastScrollAtRef = useRef(0);
  // Size of the next background piece, tuned to how long the last one held the main thread
  const stepRef = useRef(BACKGROUND_STEP);
  const pieceRef = useRef<{ at: number; added: number } | null>(null);

  /** Builds one more piece of older messages without moving what the reader is looking at. */
  const revealEarlier = (step?: number): boolean => {
    const el = scrollRef.current;
    if (!el || start <= 0 || anchorRef.current) return false;
    const first = el.querySelector<HTMLElement>('[data-msg-id]');
    if (!first?.dataset.msgId) return false;
    seenTopRef.current = el.scrollTop;
    anchorRef.current = { id: first.dataset.msgId, top: first.offsetTop };
    const next = earlierStart(start, step);
    pieceRef.current = { at: performance.now(), added: start - next };
    setStored({ convId, start: next });
    return true;
  };

  const onScroll = () => {
    lastScrollAtRef.current = performance.now();
    const el = scrollRef.current;
    if (el) seenTopRef.current = el.scrollTop;
    // Near the top: build ahead of the reader, but not more at once than this device can do quickly
    if (el && needsEarlier(start, el.scrollTop, el.clientHeight, el.scrollHeight)) {
      revealEarlier(Math.min(EARLIER_STEP, stepRef.current * 2));
    }
  };

  // Another conversation was opened: remember where its window starts, so messages that arrive at
  // the end do not move it
  useLayoutEffect(() => {
    if (stored.convId !== convId || stored.start !== start) setStored({ convId, start });
  }, [convId, stored.convId, stored.start, start]);

  useLayoutEffect(() => {
    previousTotalRef.current = total;
  });

  // After older messages were built above, put the first message the reader saw back where it was;
  // and keep adding while what is built does not fill the screen
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const anchor = anchorRef.current;
    anchorRef.current = null;
    const piece = pieceRef.current;
    pieceRef.current = null;
    sizeNewMessages(el);
    if (piece) stepRef.current = nextBackgroundStep(performance.now() - piece.at, piece.added);
    if (anchor) {
      // The reader may have kept scrolling while the older messages were being built, so the view
      // is moved by the height that was added above, never back to where it was. The browser's own
      // scroll anchoring usually does this already; only add it when it did not.
      const node = el.querySelector<HTMLElement>(`[data-msg-id="${anchor.id}"]`);
      if (node) {
        const added = node.offsetTop - anchor.top;
        const now = el.scrollTop;
        const seen = seenTopRef.current;
        if (added > 0.5 && Math.abs(now - (seen + added)) > Math.abs(now - seen)) el.scrollTop += added;
      }
    }
    if (needsMoreToFill(start, el.clientHeight, el.scrollHeight)) revealEarlier();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, total]);

  // The older messages are built a few at a time while the app is idle, so scrolling up does not
  // reach a part that is not built yet. It waits while the reader scrolls or an answer is written.
  useEffect(() => {
    if (start <= 0 || paused) return;
    let timer = 0;
    let idle = 0;
    const schedule = () => {
      const box = scrollRef.current;
      // Close to the top of what is built (a fast fling gets there in a second or two) the next
      // piece follows almost at once and does not wait for the scrolling to stop
      const hurry = !!box && isNearBuiltTop(box.scrollTop, box.clientHeight);
      timer = window.setTimeout(() => {
        const run = () => {
          const now = scrollRef.current;
          const urgent = !!now && isNearBuiltTop(now.scrollTop, now.clientHeight);
          const scrolledRecently = performance.now() - lastScrollAtRef.current < 300;
          // A built piece changes `start`, which schedules the next one; when nothing was built
          // (scrolling, or the last piece is still being placed) try again shortly
          if ((scrolledRecently && !urgent) || !revealEarlier(stepRef.current)) schedule();
        };
        if (hurry) run();
        else if ('requestIdleCallback' in window) idle = window.requestIdleCallback(run, { timeout: 1500 });
        else run();
      }, hurry ? 30 : 180);
    };
    schedule();
    return () => {
      window.clearTimeout(timer);
      if (idle && 'cancelIdleCallback' in window) window.cancelIdleCallback(idle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, convId, paused]);

  return { start, revealEarlier, onScroll };
}
