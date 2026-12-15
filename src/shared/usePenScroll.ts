import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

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

/**
 * Enables native tablet-style Stylus/Pen scrolling on a chat container:
 * - Normal pen drag smoothly scrolls the chat with inertial momentum (never highlights text!).
 * - Holding the pen still (~480ms long-press) enters Text Select Mode so the user can freely
 *   highlight & copy text/equations with the pen.
 * - Mouse and touch inputs remain 100% unaffected.
 */
export function usePenScroll(scrollRef: React.RefObject<HTMLDivElement | null>) {
  const [penSelectMode, setPenSelectMode] = useState(false);
  const [penLockNoSelect, setPenLockNoSelect] = useState(false);

  const penSelectModeRef = useRef(penSelectMode);
  penSelectModeRef.current = penSelectMode;

  const gestureRef = useRef<PenGestureState | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const momentumRafRef = useRef<number | null>(null);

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

  const exitPenSelectMode = useCallback(() => {
    setPenSelectMode(false);
    window.getSelection()?.removeAllRanges();
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'pen') return;

      // In Text Select Mode, allow normal pen text selection
      if (penSelectModeRef.current) return;

      // Allow normal clicks on interactive controls unless user starts dragging
      const target = e.target as HTMLElement | null;
      const isInteractive = Boolean(target?.closest('button, a, input, textarea, select'));

      clearTimers();
      setPenLockNoSelect(true);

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
        longPressTimerRef.current = window.setTimeout(() => {
          const g = gestureRef.current;
          if (g && !g.dragging) {
            gestureRef.current = null;
            setPenLockNoSelect(false);
            setPenSelectMode(true);
          }
        }, LONG_PRESS_SELECT_MS);
      }
    },
    [clearTimers]
  );

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'pen' || penSelectModeRef.current) return;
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
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }

      const g = gestureRef.current;
      gestureRef.current = null;
      setPenLockNoSelect(false);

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
