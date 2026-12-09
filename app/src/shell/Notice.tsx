export interface NoticeProps {
  /** The message; null hides the notice. */
  text: string | null;
  /** When set, a "not loaded" hatch swatch with this caption explains the hatched areas. */
  hatchLabel?: string;
  retryLabel: string;
  onRetry(): void;
  testId: string;
}

/**
 * A notice that some data failed to load, with Retry (design 2, "Load failure"; AC-24).
 *
 * The live region stays in the page while the notice is hidden, so screen readers announce the
 * message when it appears. It is polite: a partial load does not interrupt the reader.
 */
export function Notice({ text, hatchLabel, retryLabel, onRetry, testId }: NoticeProps) {
  return (
    <div className="data-notice-region" role="status" aria-live="polite">
      {text !== null && (
        <div className="data-notice" data-testid={testId}>
          <p>{text}</p>
          {hatchLabel !== undefined && (
            <p className="data-notice-legend">
              <span className="legend-swatch legend-hatch" aria-hidden="true" />
              {hatchLabel}
            </p>
          )}
          <button type="button" onClick={onRetry} data-testid={`${testId}-retry`}>
            {retryLabel}
          </button>
        </div>
      )}
    </div>
  );
}
