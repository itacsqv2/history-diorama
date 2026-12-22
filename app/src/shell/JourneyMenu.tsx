import { useCallback, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { JourneyListLoader } from './JourneyListLoader';
import { startJourney } from './startJourney';
import { useDismiss } from './useDismiss';

/**
 * The journeys menu in the top bar (#271, design 3): a button that shows or hides the list of guided journeys, like the layers
 * menu. The first opening loads the list chunk; it reads `journeys/index.json` and both stay for later openings. On a phone this
 * button is hidden (one top bar row at 390 px) and the same list opens from the layers menu.
 */
export function JourneyMenu() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, root, button, close);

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
          <JourneyListLoader
            onPick={(id) => {
              // Focus goes to the button first: the journey remembers what had focus when it opened, and gives it back on Leave.
              close();
              button.current?.focus();
              startJourney(id);
            }}
          />
        )}
      </div>
    </div>
  );
}
