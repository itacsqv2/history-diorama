import { lazy, Suspense, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18n';

/** The popover, the list and the hash write are one lazy chunk (#271, design 3.9): the top bar holds the button only. */
const JourneyPopover = lazy(() => import('./JourneyPopover'));

/**
 * The journeys menu in the top bar (#271, design 3): a button that shows or hides the list of guided journeys, like the layers
 * menu. The first opening loads the popover; it reads `journeys/index.json` and keeps both for later openings.
 */
export function JourneyMenu() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();

  return (
    <div ref={root} className="layers journeys">
      <button
        ref={button}
        type="button"
        className="topbar-button"
        aria-expanded={open}
        aria-controls={listId}
        data-testid="journeys-open"
        onClick={() => {
          setMounted(true);
          setOpen((o) => !o);
        }}
      >
        <svg className="layers-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
          <path d="M4 16c0-5 12-3 12-8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="4" cy="16" r="2" fill="currentColor" />
          <circle cx="16" cy="6" r="2" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
        <span className="layers-text">{t('journeys.open')}</span>
      </button>
      <div id={listId} className="layers-menu journeys-menu" hidden={!open} role="group" aria-label={t('journeys.label')} data-testid="journeys-menu">
        {mounted && (
          <Suspense fallback={<p className="journeys-note">{t('journeys.loading')}</p>}>
            <JourneyPopover open={open} root={root} button={button} onClose={() => setOpen(false)} />
          </Suspense>
        )}
      </div>
    </div>
  );
}
