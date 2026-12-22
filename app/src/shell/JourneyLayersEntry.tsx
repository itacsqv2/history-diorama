import { useId, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { JourneyListLoader } from './JourneyListLoader';
import { startJourney } from './startJourney';

/**
 * The way into the guided journeys on a phone (#271): an item at the end of the layers menu, which opens the same lazy list.
 * The top bar has no room for a button of its own at 390 px, so the desktop button (`JourneyMenu`) is hidden there. `onPick`
 * closes the layers menu and puts focus on its button, before the journey opens, so Leave gives focus back to it.
 */
export function JourneyLayersEntry({ onPick }: { onPick(): void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <div className="layers-journeys">
      <button type="button" className="layers-journeys-button" aria-expanded={open} aria-controls={listId} data-testid="journeys-layers-open" onClick={() => setOpen((o) => !o)}>
        {t('journeys.open')}
      </button>
      <div id={listId} hidden={!open}>
        {open && (
          <JourneyListLoader
            onPick={(id) => {
              onPick();
              startJourney(id);
            }}
          />
        )}
      </div>
    </div>
  );
}
