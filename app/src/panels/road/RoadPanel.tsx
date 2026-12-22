import { useId } from 'react';
import { format } from '@diorama/time';
import { useI18n } from '../../i18n/I18n';
import type { Road } from '../../map/roads';
import { ITINERE_NAME, ITINERE_URL } from '../../map/roads';
import { ExternalLink } from '../links';

/**
 * The selected Roman road at the top of the panel (#270 PR 3): its name, class, length, the years it is drawn for and whether the
 * source dates it, the certainty of its course, and the Itiner-e dataset it comes from (CC BY 4.0). The strings of the file are React
 * text, never HTML. A road the source gives no date (`dating: 'span'`) says so: it is drawn for the whole span of the dataset, which
 * is not a claim about when it was built.
 */

/** The years a road is drawn for: its first year, and its last when it runs to another year. `t1` is the end of the last year. */
export function roadYears(t0: number, t1: number, lang: 'en' | 'it', range: (from: string, to: string) => string): string {
  const first = format(Math.floor(t0), 1, lang);
  const lastYear = Math.ceil(t1) - 1;
  return lastYear > Math.floor(t0) ? range(first, format(lastYear, 1, lang)) : first;
}

export default function RoadPanel({ road, onClear }: { road: Road; onClear(): void }) {
  const { t, lang } = useI18n();
  const headingId = useId();
  const years = roadYears(road.t0, road.t1, lang, (a, b) => t('event.when.range', { from: a, to: b }));
  const [before = '', after = ''] = t('road.source', { name: '\u0000' }).split('\u0000');
  return (
    <section className="panel-section event" aria-labelledby={headingId} data-testid="road-panel" data-road={road.id}>
      <h2 id={headingId} className="event-head">
        {t('road.heading')}
      </h2>
      <p className="event-title event-head" data-testid="road-title">
        {road.name}
      </p>
      <dl className="event-facts">
        <dt>{t('road.class')}</dt>
        <dd data-testid="road-class">{t(`road.class.${road.kind}`)}</dd>
        <dt>{t('road.length')}</dt>
        <dd data-testid="road-length">{t('road.km', { km: String(Math.round(road.km)) })}</dd>
        <dt>{t('road.when')}</dt>
        <dd data-testid="road-when" data-dating={road.dating}>
          {years}
        </dd>
        <dt>{t('road.certainty')}</dt>
        <dd data-testid="road-certainty" data-certainty={road.certainty}>
          {t(`road.certainty.${road.certainty}`)}
        </dd>
      </dl>
      <p className="event-note" data-testid="road-dating-note">
        {t(`road.dating.${road.dating}`)}
      </p>
      <p data-testid="road-source">
        {before}
        <ExternalLink href={ITINERE_URL}>{ITINERE_NAME}</ExternalLink>
        {after}
      </p>
      <div role="status" aria-live="polite" className="visually-hidden" data-testid="road-announce">
        {t('road.announce', { name: road.name })}
      </div>
      <button type="button" className="polity-clear" data-testid="road-clear" onClick={onClear}>
        {t('road.clear')}
      </button>
    </section>
  );
}
