import { useId } from 'react';
import { format } from '@diorama/time';
import { useI18n } from '../../i18n/I18n';
import { isFoundation, isTrade, type Flow } from '../../map/flows';
import { calendarKey } from '../event/format';
import { dasVoyageUrl, ExternalLink, wikidataItemUrl } from '../links';

/**
 * The selected flow at the top of the panel (#270 PR 2): its name, "From X to Y", the years, the certainty, a line saying that
 * the drawn line is an arc and not the route, and the Wikidata item it comes from. The strings of the file are React text, never HTML.
 * A monastic foundation says "Daughter house of X, founded in Y" instead. A Dutch East India flow says how many voyages the register counts,
 * by decade, what it leaves out, and why its line passes the Cape or not. The panel reads the first segment, which for every kind is the only one.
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

/** The years of departure in which the register lacks the arrival of many homeward ships; `flow.trade.gap` names them. */
const GAPS = [[1600, 1609], [1670, 1689]] as const;

/** The register's id of the Cape, in a trade flow's id. */
const CAPE = 'pl066';

/** Why the line of a trade flow passes the Cape or not: it `ends` there, the register dates a `call`, or it dates `none`. */
export function capeOf(flow: Pick<Flow, 'id'>): 'ends' | 'call' | 'none' {
  if (flow.id.includes(CAPE)) return 'ends';
  return flow.id.endsWith(':cape') ? 'call' : 'none';
}

export default function FlowPanel({ flow, onClear }: { flow: Flow; onClear(): void }) {
  const { t, lang } = useI18n();
  const headingId = useId();
  const seg = flow.segments[0]!;
  const trade = isTrade(flow);
  const words = isFoundation(flow) ? 'flow.foundation' : trade ? 'flow.trade' : 'flow';
  const route = trade ? (`flow.trade.route.${capeOf(flow)}` as const) : isFoundation(flow) ? 'flow.foundation.route' : 'flow.route';
  const home = flow.id.startsWith('flow:das:home:');
  const notRoute = trade ? (`flow.trade.notRoute.${capeOf(flow)}` as const) : isFoundation(flow) ? 'flow.foundation.notRoute' : 'flow.notRoute';
  const name = nameOf(flow.names, lang);
  const from = nameOf(flow.from.names, lang);
  const to = nameOf(flow.to.names, lang);
  const ref = seg.ref || flow.qid || '';
  const link = trade ? dasVoyageUrl(ref) : wikidataItemUrl(ref);
  const [before = '', after = ''] = t(trade ? 'flow.trade.source' : 'flow.source', { qid: '\u0000' }).split('\u0000');
  const range = (a: string, b: string) => t('event.when.range', { from: a, to: b });
  const years = voyageYears(seg.t0, seg.t1, lang, range);
  const periods = seg.periods ?? [];
  const count = periods.reduce((sum, p) => sum + p[2], 0);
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
        {t(route, { from: from.text, to: to.text, year: years, count: String(count) })}
      </p>
      {trade && (
        <p data-testid="flow-scope">
          {t('flow.trade.scope')} {t(home ? 'flow.trade.left.home' : 'flow.trade.left.out')}
        </p>
      )}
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
      {trade && (
        <table className="trade-periods" data-testid="flow-periods">
          <caption>{t('flow.trade.periods')}</caption>
          <tbody>
            {periods.map(([t0, t1, voyages]) => (
              <tr key={t0}>
                <th scope="row">{voyageYears(t0, t1, lang, range)}</th>
                <td>{voyages}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {home && periods.some(([t0]) => GAPS.some(([a, b]) => t0 >= a && t0 <= b)) && <p data-testid="flow-gap">{t('flow.trade.gap')}</p>}
      {seg.basis === 'endpoints' && (
        <p className="event-note" data-testid="flow-not-route">
          {t(notRoute)}
        </p>
      )}
      <p data-testid="flow-source">
        {before}
        {link ? <ExternalLink href={link}>{trade ? t('flow.trade.first') : ref}</ExternalLink> : ref}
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
