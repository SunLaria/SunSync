import { useEffect, useRef } from 'react';

/**
 * Lets a stylus move the window by the same title bars the mouse uses. Tauri's own
 * `data-tauri-drag-region` handling does not move the window for pens, so pen presses start the
 * native move here (the same way resizing already works).
 */
export function usePenWindowDrag(startMove: () => Promise<unknown>) {
  const startRef = useRef(startMove);
  startRef.current = startMove;

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'pen' || e.button !== 0) return;
      // Only the bar itself: its buttons do not carry the attribute and keep their taps
      if (!(e.target instanceof Element) || !e.target.hasAttribute('data-tauri-drag-region')) return;
      // Also cancels the emulated mouse events, so Tauri does not start a second drag
      e.preventDefault();
      startRef.current().catch(() => {});
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, []);
}
