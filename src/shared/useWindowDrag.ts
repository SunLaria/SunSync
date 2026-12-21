import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '@/lib/tauri';

export interface WindowMover {
  /** Current top-left corner of the window in physical pixels. */
  position: () => Promise<[number, number]>;
  moveTo: (x: number, y: number, byMouse: boolean) => Promise<unknown>;
}

interface Drag {
  pointerId: number;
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
  sending: boolean;
  dirty: boolean;
}

const BUTTON_DRAG_THRESHOLD_PX = 8;

function capture(drag: Drag) {
  try {
    drag.region.setPointerCapture(drag.pointerId);
  } catch {
    // the pen is already gone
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

  const send = (d: Drag) => {
    d.dirty = false;
    return mover
      .moveTo(Math.round(d.origin![0] + d.dx), Math.round(d.origin![1] + d.dy), d.byMouse)
      .catch(() => {});
  };

  // One request at a time, always with the newest position, so slow frames never queue up
  const flush = (d: Drag) => {
    if (!d.active || !d.origin || d.sending || !d.dirty) return;
    d.sending = true;
    void send(d).then(() => {
      d.sending = false;
      flush(d);
    });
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
      byMouse,
      region,
      lastX: e.screenX,
      lastY: e.screenY,
      scale: window.devicePixelRatio,
      dx: 0,
      dy: 0,
      active: !onButton,
      origin: null,
      sending: false,
      dirty: false,
    };
    drag = d;
    if (d.active) capture(d);
    mover
      .position()
      .then((origin) => {
        d.origin = origin;
        flush(d);
      })
      .catch(() => {});
  };

  const onMove = (e: PointerEvent) => {
    const d = drag;
    if (!d || e.pointerId !== d.pointerId) return;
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
      // Capturing also keeps the button from being clicked when the pen lifts
      capture(d);
    }
    flush(d);
  };

  // `flush` keeps running until the last position is sent, so the window lands under the pen
  const onEnd = (e: PointerEvent) => {
    if (drag?.pointerId === e.pointerId) drag = null;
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
      },
      navigator.userAgent.includes('Windows')
    );
  }, []);
}
