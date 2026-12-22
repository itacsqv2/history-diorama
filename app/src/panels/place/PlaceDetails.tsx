import { useContext, useEffect, useRef, useState, type Ref } from 'react';
import type { DetailShard } from '@diorama/schema';
import { creditEntries } from '../../credits/entries';
import { usePolityAt, type PolityHere } from '../../data/polityAt';
import type { LookupOut } from '../../data/protocol';
import { useI18n } from '../../i18n/I18n';
import { BordersContext } from '../../state/layers';
import type { MessageKey } from '../../i18n/catalogue';
import { NameItems, SourceLine } from '../event/EventDetails';
import { useNames } from '../event/names';
import { useItemStore } from '../event/store';
import { useSources } from '../links';
import { Photo } from '../Photo';
import { pickLabel } from '@diorama/schema/labels';
import { fill, Name as PolityNameText } from '../polity/PolityPanel';
import { usePolityStore } from '../polity/store';
import { SourceText } from '../SourceText';
import { historyNeedle, keepPeople, useHistory, type History } from './history';
import { EventRows } from './rows';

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
  const borders = useContext(BordersContext);
  // Hidden borders draw no fill to probe (#62 review S1): say so rather than "none" or "not on the map".
  if (!borders) return <span data-testid="place-polity-hidden">{t('layers.bordersHidden')}</span>;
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
 * which stays while its content changes. The person view shows its events with it (#151): `testId`
 * prefixes every test ID, and `emptyKey` is the "No dated items" line.
 */
export function HistoryItems({ history, onOpen, ref, testId: tid = 'place-history', emptyKey = 'place.history.empty' }: {
  history: Pick<History, 'events' | 'loading' | 'failed' | 'more' | 'loadMore' | 'retry'>;
  onOpen: (id: string) => void;
  ref?: Ref<HTMLDivElement>;
  testId?: string;
  emptyKey?: MessageKey;
}) {
  const { t } = useI18n();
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
    <div className="event-related" ref={setRef} tabIndex={-1} data-testid={tid}>
      {events && events.length > 0 && <EventRows events={events} onOpen={onOpen} testId={`${tid}-row`} whenTestId={`${tid}-when`} />}
      {events && events.length === 0 && !loading && !failed && more === 0 && <p data-testid={`${tid}-empty`}>{t(emptyKey)}</p>}
      {loading && <p data-testid={`${tid}-loading`}>{t('place.history.loading')}</p>}
      {failed && (
        <>
          <p data-testid={`${tid}-failed`}>{t('place.history.failed')}</p>
          <button type="button" className="polity-clear" data-testid={`${tid}-retry`} onClick={keepFocus(history.retry)}>
            {t('place.history.retry')}
          </button>
        </>
      )}
      {!loading && !failed && more > 0 && (
        <button type="button" className="polity-clear" data-testid={`${tid}-more`} onClick={keepFocus(history.loadMore)}>
          {t('place.history.more', { count: more })}
        </button>
      )}
    </div>
  );
}

/**
 * The people of the rows by name, then "and N more". The IDs once shown stay, and the list never grows
 * past 12, so a selection loads at most 12 person shards however many pages "Load more" adds.
 */
function People({ events }: { events: readonly LookupOut[] }) {
  const { t } = useI18n();
  const { link } = useItemStore();
  const [kept, setKept] = useState<readonly string[]>([]);
  const { shown, more } = keepPeople(kept, events);
  if (shown.length !== kept.length) setKept(shown);
  const names = useNames(shown);
  if (shown.length === 0) return null;
  return (
    <>
      <h4 className="event-sources-heading">{t('place.people')}</h4>
      <div className="place-people">
        <NameItems names={names} more={more} testId="place-people" onOpen={(id) => link(id, 'panel')} />
      </div>
    </>
  );
}

/**
 * The Wikidata item of a `wd:Q…` record with the `src:wikidata` record: the source of a place, and of a
 * person (#151), whose records carry no `sources` of their own.
 */
export function WikidataSources({ id, testId, heading }: { id: string; testId: string; heading: MessageKey }) {
  const { t } = useI18n();
  const records = useSources(true);
  const entry = records ? (creditEntries(records).datasets.find((d) => d.id === 'src:wikidata') ?? null) : null;
  const qid = placeQid(id);
  return (
    <>
      <h4 className="event-sources-heading">{t(heading)}</h4>
      <ul className="event-sources" data-testid={testId}>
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
      {/* Sources first, in the DOM as on screen (1.3.2, 2.4.3; #209). */}
      <WikidataSources id={detail.id} testId="place-sources" heading="place.sources" />
      {/* After the sources, so the photo does not push them below the phone sheet's fold (#209, #167). */}
      <Photo key={record.id} photo={record.photo} photos={record.photos} id={record.id} name={pickLabel(record.names, lang)?.text ?? null} />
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
    </>
  );
}
