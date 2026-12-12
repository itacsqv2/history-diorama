import { useEffect, useRef } from 'react';

export interface NoticeProps {
  /** The message; null hides the notice. */
  text: string | null;
  /** When set, a "not loaded" hatch swatch with this caption explains the hatched areas. */
  hatchLabel?: string;
  retryLabel: string;
  onRetry(): void;
  /** Where focus goes when the notice closes while Retry has focus, so it never drops to the page. */
  focusAfter?(): void;
  testId: string;
  /**
   * False when another live region outside the notice announces the message, as the panel's does for
   * event failures while the panel is closed (#59). Defaults to true.
   */
  live?: boolean;
}

/**
 * A notice that some data failed to load, with Retry (design 2, "Load failure"; AC-24).
 *
 * The live region stays in the page while the notice is hidden, so screen readers announce the
 * message when it appears. It is polite: a partial load does not interrupt the reader. Retry sits
 * outside the live region, so it is not read as part of the message.
 */
export function Notice({ text, hatchLabel, retryLabel, onRetry, focusAfter, testId, live = true }: NoticeProps) {
  // Chrome fires no blur when a focused element is removed, so this stays true as the notice closes.
  const retryFocused = useRef(false);
  const open = text !== null;
  useEffect(() => {
    if (open || !retryFocused.current) return;
    retryFocused.current = false;
    focusAfter?.();
  }, [open, focusAfter]);

  return (
    <div className={open ? 'data-notice' : undefined} data-testid={open ? testId : undefined}>
      <div role={live ? 'status' : undefined} aria-live={live ? 'polite' : undefined} data-testid={`${testId}-message`}>
        {open && <p>{text}</p>}
        {open && hatchLabel !== undefined && (
          <p className="data-notice-legend">
            <span className="legend-swatch legend-hatch" aria-hidden="true" />
            {hatchLabel}
          </p>
        )}
      </div>
      {open && (
        <button
          type="button"
          onClick={onRetry}
          onFocus={() => (retryFocused.current = true)}
          onBlur={() => (retryFocused.current = false)}
          data-testid={`${testId}-retry`}
        >
          {retryLabel}
        </button>
      )}
    </div>
  );
}
