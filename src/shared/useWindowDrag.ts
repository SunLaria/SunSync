import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '@/lib/tauri';

export interface WindowMover {
  /** Current top-left corner of the window in physical pixels. */
  position: () => Promise<[number, number]>;
  /** Fire and forget: the next frame's call carries the newer position anyway. */
  moveTo: (x: number, y: number, byMouse: boolean) => Promise<unknown>;
  /** One line per drag for the diagnostics log. */
  report?: (summary: string) => void;
}

interface Drag {
  pointerId: number;
  kind: string;
  byMouse: boolean;
  region: Element;
  lastX: number;
  lastY: number;
  scale: number;
  dx: number;
  dy: number;
  /** A press on a button becomes a drag only after real movement, so taps still click. */
  active: boolean;
  origin: [number, number] | null;
  dirty: boolean;
  frame: number | null;
  started: number;
  events: number;
  sent: number;
  failed: number;
  lastSentAt: number;
  longestGap: number;
}

const BUTTON_DRAG_THRESHOLD_PX = 8;

const nextFrame = (fn: () => void): number =>
  typeof window.requestAnimationFrame === 'function'
    ? window.requestAnimationFrame(fn)
    : (setTimeout(fn, 16) as unknown as number);

function capture(drag: Drag) {
  try {
    drag.region.setPointerCapture(drag.pointerId);
  } catch {
    // the pointer is already gone
  }
}

/**
 * Moves the window directly with a finger's (and optionally the mouse's) own events. The native
 * title-bar drag is unreliable for touch and pens. A pen does not move the window: on a pen it
 * lagged behind, so it only gets its taps.
 * Title bars are marked `data-tauri-drag-region`; `data-no-window-drag` opts a part out.
 */
export function attachWindowDrag(mover: WindowMover, includeMouse: boolean): () => void {
  let drag: Drag | null = null;

  // At most one move per frame, never waiting for the previous one: a reply that comes late (or
  // never) cannot hold the window back
  const send = (d: Drag) => {
    d.frame = null;
    if (!d.active || !d.origin || !d.dirty) return;
    d.dirty = false;
    const now = performance.now();
    if (d.sent) d.longestGap = Math.max(d.longestGap, now - d.lastSentAt);
    d.lastSentAt = now;
    d.sent++;
    mover
      .moveTo(Math.round(d.origin[0] + d.dx), Math.round(d.origin[1] + d.dy), d.byMouse)
      .catch(() => d.failed++);
  };
  const schedule = (d: Drag) => {
    if (d.frame === null) d.frame = nextFrame(() => send(d));
  };

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || !(e.target instanceof Element)) return;
    const region = e.target.closest('[data-tauri-drag-region], [data-no-window-drag]');
    if (!region?.hasAttribute('data-tauri-drag-region')) return;
    if (e.target.closest('input, textarea, select')) return;
    const onButton = Boolean(e.target.closest('button, a'));
    const byMouse = e.pointerType === 'mouse';
    if (e.pointerType === 'pen') {
      // No native drag (or maximize on a double tap) from the pen's emulated mouse either
      if (!onButton) e.preventDefault();
      return;
    }
    if (e.pointerType !== 'touch' && !(byMouse && includeMouse)) return;
    // Also cancels the emulated mouse events, so Tauri does not start its own drag or maximize
    if (!onButton) e.preventDefault();

    const d: Drag = {
      pointerId: e.pointerId,
      kind: e.pointerType,
      byMouse,
      region,
      lastX: e.screenX,
      lastY: e.screenY,
      scale: window.devicePixelRatio,
      dx: 0,
      dy: 0,
      active: !onButton,
      origin: null,
      dirty: false,
      frame: null,
      started: performance.now(),
      events: 0,
      sent: 0,
      failed: 0,
      lastSentAt: 0,
      longestGap: 0,
    };
    drag = d;
    if (d.active) capture(d);
    mover
      .position()
      .then((origin) => {
        d.origin = origin;
        schedule(d);
      })
      .catch((err) => mover.report?.(`${d.kind} drag could not start: ${String(err)}`));
  };

  const onMove = (e: PointerEvent) => {
    const d = drag;
    if (!d || e.pointerId !== d.pointerId) return;
    d.events++;
    const scale = window.devicePixelRatio;
    // Coordinates jump when the window crosses to a monitor with another scale: just re-anchor
    if (scale === d.scale) {
      d.dx += (e.screenX - d.lastX) * scale;
      d.dy += (e.screenY - d.lastY) * scale;
      d.dirty = true;
    }
    d.scale = scale;
    d.lastX = e.screenX;
    d.lastY = e.screenY;
    if (!d.active && Math.hypot(d.dx, d.dy) >= BUTTON_DRAG_THRESHOLD_PX * scale) {
      d.active = true;
      // Capturing also keeps the button from being clicked when the pointer lifts
      capture(d);
    }
    schedule(d);
  };

  const onEnd = (e: PointerEvent) => {
    const d = drag;
    if (!d || d.pointerId !== e.pointerId) return;
    drag = null;
    // Land exactly where the pointer was lifted
    if (d.frame === null && d.dirty) send(d);
    if (d.active) {
      mover.report?.(
        `${d.kind} drag ${e.type === 'pointercancel' ? 'CANCELLED by the browser' : 'ended'} after ` +
          `${Math.round(performance.now() - d.started)} ms: ${d.events} moves, ${d.sent} window moves, ` +
          `${d.failed} failed, longest pause ${Math.round(d.longestGap)} ms, ` +
          `distance ${Math.round(d.dx)},${Math.round(d.dy)} px${d.origin ? '' : ', NEVER STARTED (no window position)'}`
      );
    }
  };

  window.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onEnd);
  window.addEventListener('pointercancel', onEnd);
  return () => {
    window.removeEventListener('pointerdown', onDown);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onEnd);
    window.removeEventListener('pointercancel', onEnd);
  };
}

/** Moves this window by its title bars with a finger, and with the mouse on Windows. */
export function useWindowDrag() {
  useEffect(() => {
    if (!isTauriRuntime()) return;
    // Where the mouse holds the window, so Windows' exact cursor position can be followed
    let grab: [number, number] = [0, 0];
    return attachWindowDrag(
      {
        position: async () => {
          const start = await invoke<{ window: [number, number]; grab: [number, number] }>('begin_window_drag');
          grab = start.grab;
          return start.window;
        },
        moveTo: (x, y, byMouse) =>
          byMouse
            ? invoke('move_window_with_cursor', { grabX: grab[0], grabY: grab[1] })
            : invoke('move_window_to', { x, y }),
        report: (summary) => void invoke('log_window_drag', { summary }).catch(() => {}),
      },
      navigator.userAgent.includes('Windows')
    );
  }, []);
}
