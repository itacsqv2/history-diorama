import { useId } from 'react';
import { format } from '@diorama/time';
import { useI18n } from '../../i18n/I18n';
import { isFoundation, type Flow } from '../../map/flows';
import { calendarKey } from '../event/format';
import { ExternalLink, wikidataItemUrl } from '../links';

/**
 * The selected flow at the top of the panel (#270 PR 2): its name, "From X to Y", the years, the certainty, a line saying that
 * the drawn line is an arc and not the route, and the Wikidata item it comes from. The strings of the file are React text, never HTML.
 * A monastic foundation says "Daughter house of X, founded in Y" instead. The panel reads the first segment, which for both kinds is the only one.
 */

/** The name in the reader's language, and whether it is the English one standing in for a missing Italian one. */
export function nameOf(names: { en: string; it?: string }, lang: string): { text: string; fallback: boolean } {
  if (lang === 'it' && names.it) return { text: names.it, fallback: false };
  return { text: names.en, fallback: lang !== 'en' };
}

/** The years of a segment: its first year, and its last when the voyage ended in another year. */
export function voyageYears(t0: number, t1: number | null, lang: 'en' | 'it', range: (from: string, to: string) => string): string {
  const first = format(t0, 1, lang);
  if (t1 === null) return first;
  // The end is the start of the bucket after the last one: a voyage that ended in 1947 has `t1` 1948.
  const lastYear = Math.ceil(t1) - 1;
  return lastYear > Math.floor(t0) ? range(first, format(lastYear, 1, lang)) : first;
}

export default function FlowPanel({ flow, onClear }: { flow: Flow; onClear(): void }) {
  const { t, lang } = useI18n();
  const headingId = useId();
  const seg = flow.segments[0]!;
  const words = isFoundation(flow) ? 'flow.foundation' : 'flow';
  const name = nameOf(flow.names, lang);
  const from = nameOf(flow.from.names, lang);
  const to = nameOf(flow.to.names, lang);
  const link = wikidataItemUrl(seg.ref || flow.qid);
  const [before = '', after = ''] = t('flow.source', { qid: '\u0000' }).split('\u0000');
  const years = voyageYears(seg.t0, seg.t1, lang, (a, b) => t('event.when.range', { from: a, to: b }));
  const note = seg.calendarNote ? calendarKey(seg.calendarNote) : undefined;
  return (
    <section className="panel-section event" aria-labelledby={headingId} data-testid="flow-panel">
      <h2 id={headingId} className="event-head">
        {t(`${words}.heading`)}
      </h2>
      <p className="event-title event-head" data-testid="flow-title" lang={name.fallback ? 'en' : undefined}>
        {name.text}
      </p>
      <p data-testid="flow-route">
        {t(`${words}.route`, { from: from.text, to: to.text, year: years })}
      </p>
      <dl className="event-facts">
        <dt>{t(`${words}.when`)}</dt>
        <dd data-testid="flow-when">
          {years}
          {note && <span className="event-note" data-testid="flow-calendar">{t(note)}</span>}
        </dd>
        <dt>{t('flow.certainty')}</dt>
        <dd data-testid="flow-certainty" data-certainty={seg.certainty}>
          {t(`flow.certainty.${seg.certainty}`)}
        </dd>
      </dl>
      {seg.basis === 'endpoints' && (
        <p className="event-note" data-testid="flow-not-route">
          {t(`${words}.notRoute`)}
        </p>
      )}
      <p data-testid="flow-source">
        {before}
        {link ? <ExternalLink href={link}>{seg.ref || flow.qid}</ExternalLink> : (seg.ref || flow.qid)}
        {after}
      </p>
      <div role="status" aria-live="polite" className="visually-hidden" data-testid="flow-announce">
        {t(`${words}.announce`, { name: name.text })}
      </div>
      <button type="button" className="polity-clear" data-testid="flow-clear" onClick={onClear}>
        {t('flow.clear')}
      </button>
    </section>
  );
}
