import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { JourneyLayersEntry } from './JourneyLayersEntry';
import { LAYER_IDS, type LayerId, type Layers } from '../state/layers';

/**
 * The layer menu in the top bar (#62, PRD-GEO-06): a button that shows or hides a list of checkboxes,
 * one per map layer, then "Verified only" (#156) with a line, tied by `aria-describedby`, saying what it
 * keeps. It is a disclosure, not a modal: focus stays on the button when it opens, and Tab
 * goes on into the list. Escape closes it and returns focus to the button when focus was in it; a click
 * or tap outside closes it and leaves focus where the reader put it.
 */
export function LayersMenu({ layers, onToggle, onGuide }: { layers: Layers; onToggle(id: LayerId, on: boolean): void; onGuide(): void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const hintId = useId();
  const lifeHintId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const active = document.activeElement;
      const inside = root.current?.contains(active) ?? false;
      // Escape on the map clears its selection (`selection.ts`): the menu closes only for its own Escape.
      if (!inside && active !== document.body && active !== null) return;
      setOpen(false);
      if (inside) button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="layers">
      <button
        ref={button}
        type="button"
        className="topbar-button"
        aria-expanded={open}
        aria-controls={listId}
        data-testid="layers-open"
        onClick={() => setOpen((o) => !o)}
      >
        {/* Three stacked sheets. Under 1000 px the icon stands alone and the text stays the button's name (review L7, #369). */}
        <svg className="layers-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
          <path d="M10 2 18 6 10 10 2 6Z M2 10l8 4 8-4 M2 14l8 4 8-4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
        <span className="layers-text">{t('layers.open')}</span>
      </button>
      <fieldset id={listId} className="layers-menu" hidden={!open} data-testid="layers-menu">
        <legend>{t('layers.label')}</legend>
        {LAYER_IDS.map((id) => (
          <Fragment key={id}>
            <label>
              <input
                type="checkbox"
                checked={layers[id]}
                data-testid={`layer-${id}`}
                aria-describedby={id === 'verified' ? hintId : id === 'life' ? lifeHintId : undefined}
                onChange={(e) => onToggle(id, e.target.checked)}
              />
              {t(`layers.${id}`)}
            </label>
            {id === 'life' && <p id={lifeHintId} className="layers-hint" data-testid="layer-life-hint">{t('layers.lifeHint')}</p>}
          </Fragment>
        ))}
        <p id={hintId} className="layers-hint" data-testid="layer-verified-hint">{t('layers.verifiedHint')}</p>
        <JourneyLayersEntry
          onPick={() => {
            setOpen(false);
            button.current?.focus();
          }}
        />
        {/* The guide on a phone, where the top bar has no room for its button: focus goes to this menu's button, which gets it back. */}
        <div className="layers-journeys">
          <button
            type="button"
            className="layers-journeys-button"
            aria-haspopup="dialog"
            data-testid="guide-layers-open"
            onClick={() => {
              setOpen(false);
              button.current?.focus();
              onGuide();
            }}
          >
            {t('guide.open')}
          </button>
        </div>
      </fieldset>
    </div>
  );
}
