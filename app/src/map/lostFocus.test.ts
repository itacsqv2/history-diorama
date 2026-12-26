import { describe, expect, it } from 'vitest';
import { watchLostFocus } from './lostFocus';

/** A pane with a canvas and a button that stays, on a page that keeps the active element as a browser does. */
function setup() {
  const node = () => ({ isConnected: true });
  const [canvas, stays, outside, body] = [node(), node(), node(), node()];
  const listeners = new Map<string, (e: Event) => void>();
  const page = { activeElement: body as unknown, body };
  const pane = {
    contains: (n: never) => [canvas, stays].includes(n) && (n as { isConnected: boolean }).isConnected,
    addEventListener: (type: string, fn: (e: Event) => void) => void listeners.set(type, fn),
    removeEventListener: (type: string) => void listeners.delete(type),
  };
  const watch = watchLostFocus(pane, stays, page);
  const fire = (type: string, target: unknown) => listeners.get(type)?.({ target } as Event);
  const focus = async (to: object) => {
    const from = page.activeElement;
    page.activeElement = to;
    if (from === canvas || from === stays) fire('focusout', from);
    if (to === canvas || to === stays) fire('focusin', to);
    await Promise.resolve();
  };
  const removeCanvas = async (sendsFocusOut: boolean) => {
    canvas.isConnected = false;
    page.activeElement = body;
    if (sendsFocusOut) fire('focusout', canvas);
    await Promise.resolve();
  };
  return { watch, focus, removeCanvas, canvas, stays, outside, body, listeners };
}

describe('watchLostFocus (#158)', () => {
  it.each([true, false])('says the focus was lost when the focused canvas is removed (focusout sent: %s)', async (sends) => {
    const p = setup();
    await p.focus(p.canvas);
    expect(p.watch.lost()).toBe(false);
    await p.removeCanvas(sends);
    expect(p.watch.lost()).toBe(true);
  });

  it('never takes the focus from where the reader moved it', async () => {
    for (const to of ['outside', 'stays', 'body'] as const) {
      const p = setup();
      await p.focus(p.canvas);
      await p.focus(p[to]);
      await p.removeCanvas(false);
      expect(p.watch.lost(), to).toBe(false);
    }
  });

  it('stops listening', () => {
    const p = setup();
    p.watch.stop();
    expect(p.listeners.size).toBe(0);
  });
});
