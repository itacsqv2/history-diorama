import { useEffect, useRef, useState, type Ref } from 'react';
import type { DetailShard } from '@diorama/schema';
import { creditEntries } from '../../credits/entries';
import { usePolityAt, type PolityHere } from '../../data/polityAt';
import type { LookupOut } from '../../data/protocol';
import { useI18n } from '../../i18n/I18n';
import type { MessageKey } from '../../i18n/catalogue';
import { NameItems, SourceLine } from '../event/EventDetails';
import { eventWhen } from '../event/format';
import { useNames } from '../event/names';
import { useItemStore } from '../event/store';
import { useSources } from '../links';
import { fill, Name as PolityNameText } from '../polity/PolityPanel';
import { usePolityStore } from '../polity/store';
import { SourceText } from '../SourceText';
import { historyNeedle, keepPeople, useHistory, type History } from './history';

/**
 * The place view (#58 PR 2, design 2 "Selecting", 3.8): under the place's name (the event panel's `h3`),
 * its type, the polity drawn under it at the map's date, its dated history as buttons, the people of that
 * history and its source. Every string from the data goes through `SourceText`, as React text, never HTML
 * (design 3.11). The place's own interval is not printed: it has no precision of its own (Q4 of 12-10),
 * and its construction shows as a history row at the source's precision.
 *
 * A lazy chunk of its own (design 3.9), loaded on the first place selection.
 */

type PlaceDetail = Extract<DetailShard, { kind: 'place' }>;

/** The place types the pipeline gives (`pipeline/events/place_rules.json`). */
export const PLACE_TYPES = ['settlement', 'building', 'religious-building', 'museum', 'fortification', 'palace', 'archaeological-site', 'monument'] as const;

/** The QID of a `wd:Q…` place ID, checked, or null. */
export function placeQid(id: string): string | null {
  const m = /^wd:(Q[1-9]\d*)$/.exec(id);
  return m ? m[1] : null;
}

/** The place's point, if the record has a usable one. */
function pointOf(record: PlaceDetail['record']): [number, number] | null {
  const c = (record as { point?: { coordinates?: unknown } }).point?.coordinates;
  if (!Array.isArray(c) || c.length !== 2) return null;
  const [lon, lat] = c as unknown[];
  return typeof lon === 'number' && typeof lat === 'number' && Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : null;
}

function PlaceType({ slug }: { slug: string }) {
  const { t } = useI18n();
  // An unknown slug is data: it goes through SourceText, marked as English for an Italian reader.
  return (PLACE_TYPES as readonly string[]).includes(slug) ? t(`place.type.${slug}` as MessageKey) : <SourceText text={{ en: slug }} />;
}

/** "In {polity}" as a button that selects it, or why no polity can be named. Apart from its probe, for tests. */
export function PolityLine({ here, onSelect }: { here: PolityHere | undefined; onSelect: (here: Extract<PolityHere, { kind: 'polity' }>) => void }) {
  const { t } = useI18n();
  if (here === undefined) return null;
  if (here.kind === 'off') return <span data-testid="place-polity-off">{t('place.polity.off')}</span>;
  if (here.kind === 'none') return <span data-testid="place-polity-none">{t('place.polity.none')}</span>;
  return (
    <button type="button" className="event-related-button" data-testid="place-polity-button" data-id={here.selected.e} onClick={() => onSelect(here)}>
      {fill(t, 'place.polity.in', { name: <PolityNameText name={here.selected.name} /> })}
    </button>
  );
}

/**
 * The history block: loading, the rows as buttons (oldest first), "Load more", a failed page with Retry,
 * or "No dated items". Apart from its lookup, for tests. Retry and "Load more" keep focus in the block,
 * which stays while its content changes.
 */
export function HistoryItems({ history, onOpen, ref }: { history: Pick<History, 'events' | 'loading' | 'failed' | 'more' | 'loadMore' | 'retry'>; onOpen: (id: string) => void; ref?: Ref<HTMLDivElement> }) {
  const { lang, t } = useI18n();
  const box = useRef<HTMLDivElement | null>(null);
  const { events, loading, failed, more } = history;
  const keepFocus = (act: () => void) => () => {
    box.current?.focus();
    act();
  };
  const setRef = (el: HTMLDivElement | null) => {
    box.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) ref.current = el;
  };
  return (
    <div className="event-related" ref={setRef} tabIndex={-1} data-testid="place-history">
      {events && events.length > 0 && <HistoryRows events={events} lang={lang} onOpen={onOpen} />}
      {events && events.length === 0 && !loading && !failed && more === 0 && <p data-testid="place-history-empty">{t('place.history.empty')}</p>}
      {loading && <p data-testid="place-history-loading">{t('place.history.loading')}</p>}
      {failed && (
        <>
          <p data-testid="place-history-failed">{t('place.history.failed')}</p>
          <button type="button" className="polity-clear" data-testid="place-history-retry" onClick={keepFocus(history.retry)}>
            {t('place.history.retry')}
          </button>
        </>
      )}
      {!loading && !failed && more > 0 && (
        <button type="button" className="polity-clear" data-testid="place-history-more" onClick={keepFocus(history.loadMore)}>
          {t('place.history.more', { count: more })}
        </button>
      )}
    </div>
  );
}

function HistoryRows({ events, lang, onOpen }: { events: readonly LookupOut[]; lang: Parameters<typeof eventWhen>[1]; onOpen: (id: string) => void }) {
  const { t } = useI18n();
  return (
    <ul className="event-related-list">
      {events.map((e) => (
        <li key={e.id}>
          <button type="button" className="event-related-button" data-testid="place-history-row" data-id={e.id} onClick={() => onOpen(e.id)}>
            <span className="event-note" data-testid="place-history-when">{eventWhen(e, lang, t).text}</span>
            {e.title !== null && e.titleLang !== null ? <SourceText text={{ [e.titleLang]: e.title }} /> : t('event.untitled')}
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * The people of the rows by name, then "and N more". The IDs once shown stay, and the list never grows
 * past 12, so a selection loads at most 12 person shards however many pages "Load more" adds.
 */
function People({ events }: { events: readonly LookupOut[] }) {
  const { t } = useI18n();
  const [kept, setKept] = useState<readonly string[]>([]);
  const { shown, more } = keepPeople(kept, events);
  if (shown.length !== kept.length) setKept(shown);
  const names = useNames(shown);
  if (shown.length === 0) return null;
  return (
    <>
      <h4 className="event-sources-heading">{t('place.people')}</h4>
      <div className="place-people">
        <NameItems names={names} more={more} testId="place-people" />
      </div>
    </>
  );
}

function Sources({ id }: { id: string }) {
  const { t } = useI18n();
  const records = useSources(true);
  const entry = records ? (creditEntries(records).datasets.find((d) => d.id === 'src:wikidata') ?? null) : null;
  const qid = placeQid(id);
  return (
    <>
      <h4 className="event-sources-heading">{t('place.sources')}</h4>
      <ul className="event-sources" data-testid="place-sources">
        <SourceLine cite={qid ? { sourceId: 'src:wikidata', locator: qid } : { sourceId: 'src:wikidata' }} entry={entry} />
      </ul>
    </>
  );
}

/**
 * The place view under the name. `focusRow`, with a new `focusRequest`, is the history row Back returns
 * to. The panel has already focused the title; once the history settles, focus moves to that row if the
 * reader has not moved it meanwhile. Back opens the first page again, so a row that "Load more" had
 * shown is not there: focus then stays on the title.
 */
export function PlaceDetails({ detail, focusRow, focusRequest, focusTitle }: { detail: PlaceDetail; focusRow: string | null; focusRequest: number; focusTitle: () => void }) {
  const { lang, t } = useI18n();
  const { link, date } = useItemStore();
  const { select } = usePolityStore();
  const record = detail.record;
  const [near] = useState(() => historyNeedle(date()));
  const history = useHistory(detail, lang, near);
  const here = usePolityAt(pointOf(record));
  const box = useRef<HTMLDivElement | null>(null);
  const wantRow = useRef<string | null>(null);

  useEffect(() => {
    if (focusRequest > 0 && focusRow) wantRow.current = focusRow;
  }, [focusRequest, focusRow]);
  const { events, loading } = history;
  useEffect(() => {
    const row = wantRow.current;
    if (!row || loading) return;
    wantRow.current = null;
    const button = box.current?.querySelector<HTMLButtonElement>(`button[data-testid="place-history-row"][data-id="${CSS.escape(row)}"]`);
    const active = document.activeElement;
    const title = box.current?.closest('section')?.querySelector('h3');
    if (active !== title && active !== document.body && active !== null) return; // the reader moved on
    if (button) button.focus();
    else focusTitle();
  }, [events, loading, focusRequest, focusTitle]);

  return (
    <>
      <dl className="event-facts">
        <dt>{t('place.type')}</dt>
        <dd data-testid="place-type"><PlaceType slug={record.placeType} /></dd>
        <dt>{t('place.polity')}</dt>
        <dd data-testid="place-polity">
          <PolityLine here={here} onSelect={(h) => select(h.selected, 'keyboard')} />
        </dd>
      </dl>
      <h4 className="event-sources-heading">{t('place.history')}</h4>
      <HistoryItems ref={box} history={history} onOpen={(id) => link(id, 'panel', { back: { place: detail.id, row: id } })} />
      {events && <People events={events} />}
      <Sources id={detail.id} />
    </>
  );
}
