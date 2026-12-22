import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { caretFromPoint, extendSelection, wordAt, type TextRange } from './penSelection';

/** Where the copy bubble goes, in viewport pixels. */
export interface CopyBubblePosition {
  left: number;
  top: number;
}

interface PenGestureState {
  pointerId: number;
  startX: number;
  startY: number;
  lastY: number;
  lastTime: number;
  velocityY: number;
  dragging: boolean;
}

const DRAG_THRESHOLD_PX = 6;
const LONG_PRESS_SELECT_MS = 480;
/** Dragging this close to the top / bottom edge scrolls while selecting. */
const EDGE_SCROLL_PX = 28;

/** One line in the diagnostics log: why a pen hold did not turn into text selection. */
function reportPen(summary: string) {
  try {
    void invoke('log_window_drag', { summary: `pen: ${summary}` }).catch(() => {});
  } catch {
    // not running inside the app
  }
}

function capture(el: Element, pointerId: number) {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // the pointer is already gone
  }
}

/** Just above the selection (below it when there is no room), or null when nothing is selected. */
function bubbleForSelection(): CopyBubblePosition | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.toString().trim()) return null;
  const box = selection.getRangeAt(0).getBoundingClientRect();
  if (!box.width && !box.height) return null;
  const top = box.top - 46 >= 8 ? box.top - 46 : Math.min(box.bottom + 8, window.innerHeight - 52);
  const left = Math.min(Math.max(box.left + box.width / 2 - 40, 8), window.innerWidth - 96);
  return { left, top };
}

/**
 * Enables native tablet-style Stylus/Pen scrolling on a chat container:
 * - Normal pen drag smoothly scrolls the chat with inertial momentum (never highlights text!).
 * - Holding the pen still (~480ms long-press) enters Text Select Mode so the user can freely
 *   highlight & copy text/equations with the pen: the same press can go straight on into a drag.
 *   The selection is drawn here, because browsers only pick a single word for a held pen.
 * - Mouse and touch inputs remain 100% unaffected.
 */
export function usePenScroll(scrollRef: React.RefObject<HTMLDivElement | null>) {
  const [penSelectMode, setPenSelectMode] = useState(false);
  // Kept for callers; always false. Toggling a no-select class on the whole chat restyled every
  // message on each pen press, which froze long chats for ~0.1 s at the start and end of a scroll.
  const penLockNoSelect = false;
  const [copyBubble, setCopyBubble] = useState<CopyBubblePosition | null>(null);

  const penSelectModeRef = useRef(penSelectMode);
  penSelectModeRef.current = penSelectMode;

  const gestureRef = useRef<PenGestureState | null>(null);
  /** The live selection drag; `anchor` is null until the pen touches text. */
  const selectDragRef = useRef<{ pointerId: number; anchor: TextRange | null } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const momentumRafRef = useRef<number | null>(null);
  /** True from a pen press until it lifts: the browser must not drag the text under it away. */
  const penDownRef = useRef(false);
  /** When and where the current pen press began, to explain a hold that did not select. */
  const holdRef = useRef<{ at: number; x: number; y: number; far: number; menu: boolean } | null>(null);

  const clearTimers = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    if (momentumRafRef.current !== null) {
      window.cancelAnimationFrame(momentumRafRef.current);
      momentumRafRef.current = null;
    }
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  // A word the pen holds gets picked by the browser, and moving the pen would then drag that word
  // around (and drop it into a text box). The pen only ever scrolls or selects here.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const noDrag = (e: Event) => {
      if (penDownRef.current && e.cancelable) e.preventDefault();
    };
    const noteMenu = () => {
      if (holdRef.current) holdRef.current.menu = true;
    };
    el.addEventListener('dragstart', noDrag);
    el.addEventListener('contextmenu', noteMenu);
    return () => {
      el.removeEventListener('dragstart', noDrag);
      el.removeEventListener('contextmenu', noteMenu);
    };
  }, [scrollRef]);

  // The browser must not scroll, pick a word or open a menu while the pen is selecting.
  // Fingers are unaffected: only a pen press starts a selection drag. Attached only in select
  // mode: blocking touch listeners make every scroll wait for the page, which lags a busy chat.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !penSelectMode) return;
    const block = (e: Event) => {
      if (selectDragRef.current && e.cancelable) e.preventDefault();
    };
    const events = ['touchstart', 'touchmove', 'contextmenu'] as const;
    events.forEach((name) => el.addEventListener(name, block, { passive: false }));
    // The copy bubble belongs to a spot on screen: scrolling leaves it behind
    const hideBubble = () => setCopyBubble(null);
    el.addEventListener('scroll', hideBubble, { passive: true });
    return () => {
      events.forEach((name) => el.removeEventListener(name, block));
      el.removeEventListener('scroll', hideBubble);
    };
  }, [scrollRef, penSelectMode]);

  const exitPenSelectMode = useCallback(() => {
    selectDragRef.current = null;
    setPenSelectMode(false);
    setCopyBubble(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'pen') return;
      penDownRef.current = true;
      holdRef.current = { at: performance.now(), x: e.clientX, y: e.clientY, far: 0, menu: false };

      // Allow normal clicks on interactive controls unless user starts dragging
      const target = e.target as HTMLElement | null;
      const isInteractive = Boolean(target?.closest('button, a, input, textarea, select'));

      if (penSelectModeRef.current) {
        // The pen's side button keeps its normal menu (copy)
        if (isInteractive || e.button !== 0) return;
        e.preventDefault();
        setCopyBubble(null);
        window.getSelection()?.removeAllRanges();
        const caret = caretFromPoint(e.currentTarget, e.clientX, e.clientY);
        selectDragRef.current = {
          pointerId: e.pointerId,
          anchor: caret && { node: caret.node, start: caret.offset, end: caret.offset },
        };
        capture(e.currentTarget, e.pointerId);
        return;
      }

      clearTimers();
      // Stops the pen from starting a text selection, without restyling the chat
      if (!target?.closest('input, textarea, [contenteditable="true"]')) e.preventDefault();

      gestureRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        lastY: e.clientY,
        lastTime: performance.now(),
        velocityY: 0,
        dragging: false,
      };

      if (!isInteractive) {
        const box = e.currentTarget;
        const { pointerId, clientX, clientY } = e;
        longPressTimerRef.current = window.setTimeout(() => {
          const g = gestureRef.current;
          if (g && !g.dragging) {
            gestureRef.current = null;
            setPenSelectMode(true);
            // Entering the mode starts clean: any earlier selection goes, and the held word is not
            // marked. Moving the pen on selects from that word, so there is nothing to undo first.
            setCopyBubble(null);
            window.getSelection()?.removeAllRanges();
            const anchor = wordAt(caretFromPoint(box, clientX, clientY));
            selectDragRef.current = { pointerId, anchor };
            capture(box, pointerId);
          }
        }, LONG_PRESS_SELECT_MS);
      }
    },
    [clearTimers]
  );

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'pen') return;
    const hold = holdRef.current;
    if (hold) hold.far = Math.max(hold.far, Math.round(Math.hypot(e.clientX - hold.x, e.clientY - hold.y)));
    const drag = selectDragRef.current;
    if (drag) {
      if (drag.pointerId !== e.pointerId || !(e.buttons & 1)) return;
      e.preventDefault();
      const box = e.currentTarget;
      const rect = box.getBoundingClientRect();
      if (e.clientY < rect.top + EDGE_SCROLL_PX) box.scrollTop -= 8;
      else if (e.clientY > rect.bottom - EDGE_SCROLL_PX) box.scrollTop += 8;
      const caret = caretFromPoint(box, e.clientX, e.clientY);
      if (!caret) return;
      drag.anchor ??= { node: caret.node, start: caret.offset, end: caret.offset };
      if (drag.anchor.start === drag.anchor.end && drag.anchor.node === caret.node && drag.anchor.start === caret.offset) return;
      extendSelection(drag.anchor, caret);
      return;
    }
    if (penSelectModeRef.current) return;
    const g = gestureRef.current;
    const el = scrollRef.current;
    if (!g || !el || g.pointerId !== e.pointerId) return;

    const totalDist = Math.hypot(e.clientX - g.startX, e.clientY - g.startY);
    if (!g.dragging && totalDist >= DRAG_THRESHOLD_PX) {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      g.dragging = true;
      window.getSelection()?.removeAllRanges();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if element cannot capture
      }
    }

    if (g.dragging) {
      const now = performance.now();
      const dt = Math.max(1, now - g.lastTime);
      const dy = e.clientY - g.lastY;
      el.scrollTop -= dy;

      // Exponentially smoothed velocity (px per 16ms frame)
      const instVel = (-dy / dt) * 16;
      g.velocityY = g.velocityY * 0.65 + instVel * 0.35;
      g.lastY = e.clientY;
      g.lastTime = now;
      e.preventDefault();
    }
  }, [scrollRef]);

  const finishGesture = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'pen') return;
      penDownRef.current = false;
      const hold = holdRef.current;
      holdRef.current = null;
      if (hold && !selectDragRef.current) {
        const held = Math.round(performance.now() - hold.at);
        // a hold that was long enough to start selecting but did not
        if (held >= 300 && held < 5000 && hold.far < 40) {
          reportPen(
            `hold of ${held} ms did not start selecting: ended by ${e.type}, pen moved up to ${hold.far} px${hold.menu ? ', context menu opened' : ''}${penSelectModeRef.current ? ', mode was already on' : ''}`
          );
        }
      }
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }

      if (selectDragRef.current?.pointerId === e.pointerId) {
        // The held-pen menu arrives just after the pen lifts; keep it blocked for that moment
        const ended = selectDragRef.current;
        setCopyBubble(bubbleForSelection());
        window.setTimeout(() => {
          if (selectDragRef.current === ended) selectDragRef.current = null;
        }, 60);
        return;
      }

      const g = gestureRef.current;
      gestureRef.current = null;

      if (!g || g.pointerId !== e.pointerId) return;
      if (g.dragging) {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }

        // Smooth inertial momentum glide after lifting the pen
        let vel = g.velocityY;
        const el = scrollRef.current;
        if (el && Math.abs(vel) > 1.2) {
          const step = () => {
            if (!scrollRef.current || Math.abs(vel) < 0.35) {
              momentumRafRef.current = null;
              return;
            }
            scrollRef.current.scrollTop += vel;
            vel *= 0.91;
            momentumRafRef.current = window.requestAnimationFrame(step);
          };
          momentumRafRef.current = window.requestAnimationFrame(step);
        }
      }
    },
    [scrollRef]
  );

  return {
    penSelectMode,
    copyBubble,
    hideCopyBubble: useCallback(() => setCopyBubble(null), []),
    penLockNoSelect,
    exitPenSelectMode,
    penHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finishGesture,
      onPointerCancel: finishGesture,
    },
  };
}
