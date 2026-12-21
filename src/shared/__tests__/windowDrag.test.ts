import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachWindowDrag } from '../useWindowDrag';

class FakeElement {
  constructor(private readonly kind: 'bar' | 'button' | 'menu' | 'chat') {}
  hasAttribute() {
    return this.kind === 'bar' || this.kind === 'button';
  }
  closest(selector: string) {
    if (selector.includes('input')) return null;
    if (selector.includes('button')) return this.kind === 'button' ? this : null;
    return this.kind === 'chat' ? null : this;
  }
  setPointerCapture() {}
}

// one frame (the tests have no requestAnimationFrame, so frames are 16 ms timers)
const settle = () => new Promise((r) => setTimeout(r, 25));

describe('attachWindowDrag', () => {
  let listeners: Record<string, (e: unknown) => void>;
  let moves: Array<[number, number]>;
  const attach = (includeMouse: boolean) =>
    attachWindowDrag(
      {
        position: async () => [1000, 400],
        moveTo: async (x, y) => void moves.push([x, y]),
      },
      includeMouse
    );
  const win = { devicePixelRatio: 2 } as Record<string, unknown>;

  const fire = (type: string, over: Record<string, unknown> = {}) => {
    const e = {
      pointerType: 'touch',
      pointerId: 7,
      button: 0,
      clientX: 100,
      clientY: 50,
      target: new FakeElement('bar'),
      preventDefault: vi.fn(),
      ...over,
    };
    listeners[type](e);
    return e;
  };

  beforeEach(() => {
    listeners = {};
    moves = [];
    win.devicePixelRatio = 2;
    win.addEventListener = (n: string, f: (e: unknown) => void) => (listeners[n] = f);
    win.removeEventListener = () => {};
    vi.stubGlobal('window', win);
    vi.stubGlobal('Element', FakeElement);
    attach(false);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('follows every finger move right away and stops when it lifts', async () => {
    expect(fire('pointerdown').preventDefault).toHaveBeenCalled();
    fire('pointermove', { clientX: 110, clientY: 55 });
    await settle();
    // The window now sits at 1020,410, so the page sees the finger relative to that spot
    fire('pointermove', { clientX: 80, clientY: 75 });
    await settle();
    expect(moves).toEqual([[1020, 410], [980, 460]]);
    fire('pointerup');
    fire('pointermove', { clientX: 300 });
    await settle();
    expect(moves).toHaveLength(2);
  });

  it('keeps following even when a window move never answers', async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal('window', win);
    vi.stubGlobal('Element', FakeElement);
    listeners = {};
    const sent: number[] = [];
    attachWindowDrag({ position: async () => [0, 0], moveTo: (x) => (sent.push(x), new Promise(() => {})) }, false);
    fire('pointerdown');
    // The finger keeps 10 page px ahead of where it holds the window, which keeps moving along
    for (let i = 1; i <= 3; i++) {
      fire('pointermove', { clientX: 110 });
      await settle();
    }
    expect(sent).toEqual([20, 40, 60]);
  });

  it('a double tap moves nothing', async () => {
    for (let i = 0; i < 2; i++) {
      expect(fire('pointerdown').preventDefault).toHaveBeenCalled();
      fire('pointerup');
      await settle();
    }
    expect(moves).toEqual([]);
  });

  it('leaves the mouse, open menus and the chat itself alone', () => {
    expect(fire('pointerdown', { pointerType: 'mouse' }).preventDefault).not.toHaveBeenCalled();
    for (const kind of ['menu', 'chat'] as const) {
      const target = new FakeElement(kind);
      expect(fire('pointerdown', { target }).preventDefault).not.toHaveBeenCalled();
    }
  });

  it('never moves the window with the pen, and keeps Tauri from dragging or maximizing it', async () => {
    for (let i = 0; i < 2; i++) {
      expect(fire('pointerdown', { pointerType: 'pen' }).preventDefault).toHaveBeenCalled();
      fire('pointermove', { pointerType: 'pen', clientX: 200 });
      fire('pointerup', { pointerType: 'pen' });
    }
    await settle();
    expect(moves).toEqual([]);
  });

  it('moves with the mouse too where that is enabled', async () => {
    attach(true);
    expect(fire('pointerdown', { pointerType: 'mouse' }).preventDefault).toHaveBeenCalled();
    fire('pointermove', { pointerType: 'mouse', clientX: 110 });
    await settle();
    expect(moves).toEqual([[1020, 400]]);
  });

  it('drags from a button only after real movement, so a tap still clicks it', async () => {
    const target = new FakeElement('button');
    expect(fire('pointerdown', { target }).preventDefault).not.toHaveBeenCalled();
    await settle();
    fire('pointermove', { clientX: 103 });
    await settle();
    expect(moves).toEqual([]);
    fire('pointermove', { clientX: 120 });
    await settle();
    expect(moves).toEqual([[1040, 400]]);
  });

  it('does not jump when the monitor scale changes', async () => {
    fire('pointerdown');
    await settle();
    win.devicePixelRatio = 1;
    // Same physical grab spot (200,100 page px at the new scale), 5 px further
    fire('pointermove', { clientX: 205, clientY: 100 });
    await settle();
    expect(moves).toEqual([[1005, 400]]);
  });
});
