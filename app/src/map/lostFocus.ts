/** What the watch reads of the page; `document`, or a test double. */
interface Page {
  readonly activeElement: unknown;
  readonly body: unknown;
}

interface Pane {
  contains(node: never): boolean;
  addEventListener(type: 'focusin' | 'focusout', listener: (e: Event) => void): void;
  removeEventListener(type: 'focusin' | 'focusout', listener: (e: Event) => void): void;
}

/**
 * Knows whether the focus fell to the page because the focused element was removed from `pane` (#158). A lost WebGL
 * context removes the canvas in its own event, before React renders, so by then the page no longer says where the focus was.
 * `stays` is the control that is never removed.
 */
export function watchLostFocus(pane: Pane, stays: unknown, page: Page = document): { lost(): boolean; stop(): void } {
  let inside = false;
  const onIn = (e: Event) => {
    inside = e.target !== stays;
  };
  const onOut = (e: Event) => {
    const from = e.target as { isConnected: boolean } | null;
    // Some browsers send `focusout` for a removed element too. Only a reader who moved the focus away ends the watch; a
    // window in the background keeps its active element.
    queueMicrotask(() => {
      if (from?.isConnected && !pane.contains(page.activeElement as never)) inside = false;
    });
  };
  pane.addEventListener('focusin', onIn);
  pane.addEventListener('focusout', onOut);
  return {
    lost: () => inside && (page.activeElement === null || page.activeElement === page.body),
    stop: () => {
      pane.removeEventListener('focusin', onIn);
      pane.removeEventListener('focusout', onOut);
    },
  };
}
