import { memo, useSyncExternalStore } from 'react';
import { deepCardSnapshot, subscribeDeepCard } from '../../data/deepTime';
import { useI18n } from '../../i18n/I18n';
import { rendererAt, type RendererId } from '../../map/renderers';
import { eraAt } from '../../timeline/scale';

/**
 * The panel before 3400 BCE (#272, design "Here & meanwhile"). No event exists there, and the map may show a plate-model
 * reconstruction, so no modern region is named and no list is shown. The panel says what Earth was like then, from data
 * the app already ships: the era, the slice and its model, and the fossil counts of the stage while the fossil layer is on.
 * The words are the map card's (`paleoText.ts`), reported through `data/deepTime.ts`.
 */

/** True when the date is before the first event, 3400 BCE: the one switch between this panel and the two lists. */
export function isDeepTime(t: number): boolean {
  return rendererAt(t) !== 'political';
}

function notes(renderer: RendererId): readonly ('panel.deep.cosmos' | 'map.prehistory.note' | 'map.deep.label' | 'map.deep.note')[] {
  switch (renderer) {
    case 'cosmos':
      return ['panel.deep.cosmos'];
    case 'prehistory':
      return ['map.prehistory.note'];
    case 'schematic':
      return ['map.deep.label', 'map.deep.note'];
    default:
      return [];
  }
}

export const DeepTime = memo(function DeepTime({ t, life }: { t: number; life: boolean }) {
  const { t: tr } = useI18n();
  const card = useSyncExternalStore(subscribeDeepCard, deepCardSnapshot, deepCardSnapshot);
  const renderer = rendererAt(t);
  // The card describes the slice the map last drew; it is shown only while the date is in the paleogeography range.
  const shown = renderer === 'paleogeography' ? card : null;
  return (
    <section className="panel-section" aria-labelledby="deep-heading" data-testid="deep-panel" data-renderer={renderer}>
      <h2 id="deep-heading" data-testid="panel-deep">
        {tr('panel.deep')}
      </h2>
      <p className="list-area" data-testid="deep-era">{tr(`era.${eraAt(t)}`)}</p>
      {notes(renderer).map((key) => <p key={key} className="panel-note" data-testid="deep-note-line">{tr(key)}</p>)}
      {shown?.live.map((line) => <p key={line} className="panel-note" data-testid="deep-slice">{line}</p>)}
      {shown?.fossils.map((f) => (
        <p key={f.before + (f.stage ?? '') + f.after} className="panel-note" data-testid="deep-fossil">
          {f.before}
          {f.stage !== null && <span lang="en">{f.stage}</span>}
          {f.after}
        </p>
      ))}
      {renderer === 'paleogeography' && !life && <p className="panel-note" data-testid="deep-life-hint">{tr('panel.deep.life')}</p>}
    </section>
  );
});
