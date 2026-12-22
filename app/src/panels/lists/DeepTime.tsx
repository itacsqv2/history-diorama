import { memo, useEffect, useState, useSyncExternalStore } from 'react';
import { certaintyOf } from '@diorama/schema/certainty';
import { LazyChunk } from '../../life/LazyChunk';
import { deepFossilsSnapshot, subscribeDeepFossils } from '../../data/deepTime';
import { useI18n } from '../../i18n/I18n';
import type { MessageKey } from '../../i18n/catalogue';
import { FOSSIL_CLASSES, fossilClassLabels } from '../../map/fossilClasses';
import { rendererAt } from '../../map/renderers';
import { formatAge, geologicOnce, inkOn, intervalName, type GeoInterval, type Rank } from '../../timeline/geologic';
import { ERA_BANDS, eraAt } from '../../timeline/scale';
import { ladderAt } from './ladder';

/**
 * The panel before 3400 BCE (#272, design "Here & meanwhile"). No event exists there, and the map may show a plate-model
 * reconstruction, so no modern region is named and no list is shown. The map card already says what the reconstruction
 * is, so this panel does not repeat it. It shows the date's place on the geologic scale as a ladder of chips in the
 * timeline's colours, the fossil counts of the stage on screen as numbers and bars, and one line on certainty.
 */

/** The first known fossils of the stage (#247): a lazy chunk, so the data file loads only when this panel shows deep time. */
const loadLifePanel = () => import('../../life/LifePanel').then((m) => ({ default: m.LifePanel }));

/** True when the date is before the first event, 3400 BCE: the one switch between this panel and the two lists. */
export function isDeepTime(t: number): boolean {
  return rendererAt(t) !== 'political';
}

/** The mark between two steps of the ladder; a symbol, not text, so it is read by no screen reader. */
const SEP = '\u203a';

const RANK_KEYS: Record<Rank, MessageKey> = {
  eon: 'panel.deep.rank.eon',
  era: 'panel.deep.rank.era',
  period: 'panel.deep.rank.period',
  epoch: 'panel.deep.rank.epoch',
  age: 'panel.deep.rank.age',
};

/** The scale, loaded once for the page; empty until it arrives or when it cannot load (the bar stays away then too). */
function useScale(): readonly GeoInterval[] {
  const [scale, setScale] = useState<readonly GeoInterval[]>([]);
  useEffect(() => {
    let live = true;
    void geologicOnce().then((s) => live && setScale(s));
    return () => {
      live = false;
    };
  }, []);
  return scale;
}

function Ladder({ t, span }: { t: number; span: number }) {
  const { lang, t: tr } = useI18n();
  const steps = ladderAt(useScale(), t, span);
  // Without a scale (the Cosmos, or a file that did not load) the era of the overview strip stands in for it.
  const fallback = steps.length === 0 && t >= ERA_BANDS.cosmos.start;
  return (
    <ol className="deep-ladder" aria-label={tr('panel.deep.position')} data-testid="deep-ladder">
      {steps.map(({ interval, zoomed }, i) => {
        const name = intervalName(interval, lang);
        return (
          <li key={interval.id} data-testid="deep-step" data-rank={interval.rank} data-zoomed={zoomed}>
            {i > 0 && <span className="deep-sep" aria-hidden="true">{SEP}</span>}
            <span
              className={zoomed ? 'deep-chip deep-chip-zoomed' : 'deep-chip'}
              style={{ background: interval.color, color: inkOn(interval.color) }}
              aria-current={zoomed ? 'true' : undefined}
            >
              <span className="deep-rank">{tr(RANK_KEYS[interval.rank])}</span>
              {name}
            </span>
          </li>
        );
      })}
      {fallback && (
        <li data-testid="deep-step" data-rank="era" data-zoomed="false">
          <span className="deep-chip deep-chip-plain">{tr(`era.${eraAt(t)}`)}</span>
        </li>
      )}
    </ol>
  );
}

function Fossils() {
  const { lang, t: tr } = useI18n();
  const f = useSyncExternalStore(subscribeDeepFossils, deepFossilsSnapshot, deepFossilsSnapshot);
  if (f === null) return null;
  const n = new Intl.NumberFormat(lang);
  const labels = fossilClassLabels(lang, tr);
  const range = [formatAge(f.stage.bAge, lang), formatAge(f.stage.tAge, lang)].join(' \u2013 ');
  const most = Math.max(...f.classes, 1);
  return (
    <div className="deep-fossils" data-testid="deep-fossils">
      <p className="deep-stage" data-testid="deep-stage">
        <span lang="en">{f.stage.name}</span>
        <span className="deep-age">{range}</span>
      </p>
      <p className="deep-numbers">
        <span><b data-testid="deep-occurrences">{n.format(f.occurrences)}</b> {tr('panel.deep.occurrences')}</span>
        <span><b data-testid="deep-cells">{n.format(f.cells)}</b> {tr('panel.deep.cells')}</span>
      </p>
      <ul className="deep-bars" aria-label={tr('panel.deep.bars')} data-testid="deep-bars">
        {f.classes.map((count, i) => (
          <li key={FOSSIL_CLASSES[i]!.min} data-testid="deep-bar">
            <span className="deep-bar-label">{labels[i]}</span>
            <span className="deep-bar-track" aria-hidden="true">
              <span className="deep-bar-fill" style={{ width: `${(count / most) * 100}%`, background: FOSSIL_CLASSES[i]!.color }} />
            </span>
            <span className="deep-bar-count">{n.format(count)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What marks a model's drawing: a dashed square and its word, as the design draws "reconstruction". */
function Certainty() {
  const { t: tr } = useI18n();
  const certainty = certaintyOf({ reconstructed: true });
  return (
    <p className="deep-certainty" data-testid="deep-certainty" data-certainty={certainty}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
        <rect x="1.5" y="1.5" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 2" />
      </svg>
      {tr('certainty.reconstruction')}
    </p>
  );
}

export const DeepTime = memo(function DeepTime({ t, span, life, onFossils }: { t: number; span: number; life: boolean; onFossils(): void }) {
  const { t: tr } = useI18n();
  const renderer = rendererAt(t);
  const paleo = renderer === 'paleogeography';
  // Fossils are counted for the last 538.8 million years only; the layer's button shows where it could draw them.
  const canShowFossils = paleo && !life && t >= ERA_BANDS.paleoMesozoic.start;
  return (
    <section className="panel-section deep-panel" aria-labelledby="deep-heading" data-testid="deep-panel" data-renderer={renderer}>
      <h2 id="deep-heading" data-testid="panel-deep">{tr('panel.deep')}</h2>
      <Ladder t={t} span={span} />
      {paleo && life && <Fossils />}
      {canShowFossils && (
        <button type="button" className="deep-fossil-button" data-testid="deep-show-fossils" onClick={onFossils}>
          {tr('panel.deep.showFossils')}
        </button>
      )}
      {paleo && (
        <LazyChunk
          load={loadLifePanel}
          props={{ t }}
          fallback={(retry) => (
            <div className="deep-life" data-testid="life-chunk-failed">
              <p className="deep-life-empty">{tr('map.life.first.failed')}</p>
              <button type="button" className="deep-life-toggle" onClick={retry} data-testid="life-chunk-retry">
                {tr('map.retry')}
              </button>
            </div>
          )}
        />
      )}
      {paleo && <Certainty />}
    </section>
  );
});
