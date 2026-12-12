import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { DetailShard } from '@diorama/schema';
import type { Lang } from '@diorama/time';
import { details } from '../../data/details';
import { lookupAnswer, type LookupOptions } from '../../data/lookup';
import type { LookupAnswer, LookupItem, LookupOut, LookupWithin } from '../../data/protocol';
import { useI18n } from '../../i18n/I18n';
import { limited, useNames, type Named } from '../event/names';
import { useItemStore } from '../event/store';
import { usePolityStore, type Reopen } from './store';
import { historyNeedle } from '../place/history';
import { relatedItems, relatedOrder } from './items';
import { EventRows } from '../place/rows';
import { SourceText } from '../SourceText';
import { formatYears } from './format';

/**
 * A polity's related events and the places of those events (#58 PR 3, PRD-GEO-05), under its facts.
 *
 * - Two disclosures, closed at first. Nothing loads until the reader opens one: then the entity's own
 *   detail shard, and one worker `lookup`, which both lists share. It asks for the `relatedEvents`, the
 *   events the data links to the polity, then for the `spatialEvents` whose years overlap the row's (#125),
 *   events inside its borders then. The list shows the linked events first, then the spatial ones, each
 *   part oldest first; a note under the heading says so whenever a spatial event is listed.
 * - The lookup holds only the selected row's years (Q3 of 12-12): at most `RELATED_CHUNKS` chunks and
 *   `RELATED_ROWS` rows, nearest the map's date when the list opens. Two notes follow, each only above
 *   0: "N more in this period" (past a cap) and "N in other periods". They are notes, not "Load more"
 *   (lead's decision of 12-12).
 * - The places are the distinct `placeId`s of those rows (Q1 of 12-12): entity records carry no places.
 *   At most `NAME_LIMIT` are named, from their own shards, then "and N more" (lead's decision of 12-12).
 * - A row selects its event or place as a panel selection, so focus moves to its title, and gives it a
 *   Back to the polity (Q7): Back selects the row the polity had, opens that list again and focuses the
 *   row once it shows, or leaves focus on the polity's name.
 *
 * A lazy chunk of its own (design 3.9): `PolityPanel` imports it once a polity with a row is shown.
 */

/** The most chunks a polity's lookup reads. */
export const RELATED_CHUNKS = 4;
/** The most related events a polity lists. */
export const RELATED_ROWS = 50;

export interface Years {
  start: number;
  last: number;
}

/**
 * The lookup's bounds for a row's inclusive `years`, as the half-open `[start, last + 1)`, with `near`
 * the map's date held inside them, between `start` and `last`.
 */
export function withinYears(years: Years, date: number): LookupWithin {
  const end = years.last + 1;
  const near = Math.min(Math.max(historyNeedle(date), years.start), years.last);
  return { start: years.start, end, near, chunks: RELATED_CHUNKS, rows: RELATED_ROWS };
}

/**
 * What a polity's lookup found: no entity record (12 relation-only IDs have none), or the rows, oldest
 * first, with `more`, the related events in the row's years not listed, and `elsewhere`, those in other
 * periods.
 */
export type Related = { kind: 'missing' } | { kind: 'found'; events: LookupOut[]; more: number; elsewhere: number };
export type Found = Extract<Related, { kind: 'found' }>;

export interface RelatedDeps {
  getDetail(id: string, options?: { reload?: boolean }): Promise<DetailShard | null>;
  lookup(items: readonly LookupItem[], lang: Lang, options: LookupOptions): Promise<LookupAnswer>;
}

const APP_DEPS: RelatedDeps = { getDetail: (id, options) => details.getDetail(id, options), lookup: lookupAnswer };

/**
 * Loads the related events of entity `e` within a row's years. Rejects when the shard or the lookup
 * fails. `reload` fetches both again past the HTTP cache, as Retry does.
 */
export async function loadRelated(e: string, within: LookupWithin, lang: Lang, deps: RelatedDeps, options: { reload?: boolean; signal?: AbortSignal } = {}): Promise<Related> {
  const detail = await deps.getDetail(e, { reload: options.reload === true });
  if (!detail || detail.kind !== 'entity') return { kind: 'missing' };
  const items = relatedItems(detail, within);
  if (items.length === 0) return { kind: 'found', events: [], more: 0, elsewhere: 0 };
  const answer = await deps.lookup(items, lang, { reload: options.reload === true, signal: options.signal, within });
  return { kind: 'found', events: relatedOrder(answer.events), more: answer.more, elsewhere: answer.elsewhere ?? 0 };
}

/**
 * The places of `events`, each once: ordered by the start of their earliest event, then by ID. The
 * first `NAME_LIMIT` are named and the rest counted.
 */
export function relatedPlaces(events: readonly LookupOut[]): { shown: string[]; more: number } {
  const first = new Map<string, number>();
  for (const e of events) {
    if (e.placeId === null) continue;
    const was = first.get(e.placeId);
    if (was === undefined || e.interval.start < was) first.set(e.placeId, e.interval.start);
  }
  const ids = [...first.keys()].sort((a, b) => first.get(a)! - first.get(b)! || (a < b ? -1 : a > b ? 1 : 0));
  return limited(ids);
}

/** The state of a polity's lookup: undefined before it is asked for and while it loads, null when it failed. */
export type RelatedState = Related | null | undefined;

/**
 * What the hook loads: nothing (null) until a list has been opened, then the entity, row years, language
 * and attempt. Also nothing while the date `t` lies outside the row's years: Back to a polity after the
 * date moved selects a saved row, which the map then replaces with the row at the drawn year, so the
 * stale row is never looked up. A date that is not a number (a test, no shell) holds nothing.
 */
export type RelatedRequest = { e: string; start: number; last: number; lang: Lang; attempt: number };

export function relatedRequest(asked: boolean, e: string, years: Years, lang: Lang, attempt: number, t = Number.NaN): RelatedRequest | null {
  return asked && rowHolds(years, t) ? { e, start: years.start, last: years.last, lang, attempt } : null;
}

/** Whether the row's years hold the year of `t`; true for a date that is not a number. */
export function rowHolds(years: Years, t: number): boolean {
  const year = Math.floor(t);
  return !(year < years.start || year > years.last);
}

export interface RelatedRunner {
  /** Loads `request` around the year `date`, after aborting the load before it; its answer is dropped. */
  run(request: RelatedRequest, date: number): void;
  /** Aborts the load in flight; its answer is dropped. */
  stop(): void;
}

/**
 * The loads behind `useRelatedOf`, apart from React so a test can drive them: at most one in flight, and
 * only its answer reaches `settle`, a failure as null.
 */
export function createRelatedRunner(deps: RelatedDeps, settle: (request: RelatedRequest, value: Related | null) => void): RelatedRunner {
  let controller: AbortController | null = null;
  const stop = () => {
    controller?.abort();
    controller = null;
  };
  return {
    run(request, date) {
      stop();
      const mine = new AbortController();
      controller = mine;
      const within = withinYears({ start: request.start, last: request.last }, date);
      loadRelated(request.e, within, request.lang, deps, { reload: request.attempt > 0, signal: mine.signal }).then(
        (value) => {
          if (!mine.signal.aborted) settle(request, value);
        },
        (error: unknown) => {
          if (mine.signal.aborted) return;
          console.warn(`DIORAMA: the related events of ${request.e} could not be loaded`, error);
          settle(request, null);
        },
      );
    },
    stop,
  };
}

/**
 * The related events of `e` in `years`, loaded only once `asked` is true, around the map's date at that
 * moment. A new row, a new language or Retry loads again; the older lookup is aborted and its answer dropped.
 */
export function useRelatedOf(e: string, years: Years, lang: Lang, asked: boolean, date: () => number, deps: RelatedDeps = APP_DEPS): { related: RelatedState; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const { start, last } = years;
  // The date now: a new row re-renders this hook, and the date is read again then.
  const holds = rowHolds({ start, last }, date());
  const request = useMemo(() => (holds ? relatedRequest(asked, e, { start, last }, lang, attempt) : null), [holds, asked, e, start, last, lang, attempt]);
  const [answer, setAnswer] = useState<{ key: RelatedRequest; value: Related | null } | null>(null);
  const when = useRef(date);
  useLayoutEffect(() => {
    when.current = date;
  });
  const [runner] = useState(() => createRelatedRunner(deps, (key, value) => setAnswer({ key, value })));
  useEffect(() => {
    if (!request) return;
    runner.run(request, when.current());
    return () => runner.stop();
  }, [request, runner]);
  const related = request !== null && answer !== null && answer.key === request ? answer.value : undefined;
  return { related, retry: () => setAttempt((a) => a + 1) };
}

/**
 * Focuses the row `wantRef` names inside `box`, once, after Back to the polity (#58 Q7): only while focus is
 * still where Back put it, on the polity's name, or on the page. A row that is not there leaves focus on
 * the name.
 */
export function focusWanted(wantRef: RefObject<string | null>, box: HTMLElement | null, testId: string): void {
  const id = wantRef.current;
  if (id === null || !box) return;
  wantRef.current = null;
  const button = box.querySelector<HTMLButtonElement>(`button[data-testid="${testId}"][data-id="${CSS.escape(id)}"]`);
  const name = box.closest('section')?.querySelector('h3');
  const active = document.activeElement;
  if (active !== name && active !== document.body && active !== null) return; // the reader moved on
  button?.focus();
}

/** A heading whose button opens and closes the region under it (`aria-expanded`, `aria-controls`). */
function Disclosure({ label, open, onToggle, testId, children }: { label: string; open: boolean; onToggle: () => void; testId: string; children: ReactNode }) {
  const id = useId();
  return (
    <>
      <h4 className="event-sources-heading polity-related-heading">
        <button type="button" className="polity-disclosure" aria-expanded={open} aria-controls={id} onClick={onToggle} data-testid={`${testId}-toggle`}>
          {label}
        </button>
      </h4>
      <div id={id} hidden={!open} data-testid={testId}>
        {open && children}
      </div>
    </>
  );
}

/**
 * What both lists show while the lookup is not found: loading, "could not be loaded" with Retry, or
 * "no related events" for an entity without a record. Retry keeps focus in the block, which stays.
 */
export function Status({ related, retry, testId, children }: { related: RelatedState; retry: () => void; testId: string; children: (found: Found) => ReactNode }) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  return (
    <div className="event-related" ref={box} tabIndex={-1} data-testid={`${testId}-box`}>
      {related === undefined && <p data-testid={`${testId}-loading`}>{t('polity.related.loading')}</p>}
      {related === null && (
        <>
          <p data-testid={`${testId}-failed`}>{t('polity.related.failed')}</p>
          <button
            type="button"
            className="polity-clear"
            data-testid={`${testId}-retry`}
            onClick={() => {
              box.current?.focus();
              retry();
            }}
          >
            {t('polity.related.retry')}
          </button>
        </>
      )}
      {related?.kind === 'missing' && <p data-testid={`${testId}-missing`}>{t('polity.related.missing')}</p>}
      {related?.kind === 'found' && children(related)}
    </div>
  );
}

/**
 * The rows, or "no related events" for these years, then "N more in this period" and "N in other periods",
 * each only above 0. Above the rows, a note that the list includes events inside the polity's borders,
 * only when a spatial row is listed (#125). When linked rows come first, the spatial rows follow in a list
 * of their own under the sub-heading "Located inside these borders", so the boundary is seen and heard.
 * Apart from its lookup, for tests. `wantRef` is the row Back returns to.
 */
export function EventsFound({ found, years, onOpen, wantRef }: { found: Found; years: Years; onOpen: (id: string) => void; wantRef?: RefObject<string | null> }) {
  const { lang, t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (wantRef) focusWanted(wantRef, box.current, 'polity-event-row');
  }, [found, wantRef]);
  const linked = found.events.filter((e) => !e.spatial);
  const spatial = found.events.filter((e) => e.spatial);
  const rows = (events: readonly LookupOut[]) => <EventRows events={events} onOpen={onOpen} testId="polity-event-row" whenTestId="polity-event-when" />;
  return (
    <div ref={box}>
      {spatial.length > 0 && <p className="event-note" data-testid="polity-events-spatial">{t('polity.related.spatial')}</p>}
      {found.events.length > 0 ? (
        <>
          {linked.length > 0 && rows(linked)}
          {linked.length > 0 && spatial.length > 0 && (
            <h5 className="event-sources-heading" data-testid="polity-events-spatial-heading">{t('polity.related.spatial.heading')}</h5>
          )}
          {spatial.length > 0 && rows(spatial)}
        </>
      ) : (
        <p data-testid="polity-events-empty">{t('polity.related.empty', { years: formatYears(years, lang, t) })}</p>
      )}
      {found.more > 0 && <p className="event-note" data-testid="polity-events-more">{t('polity.related.more', { count: found.more })}</p>}
      {found.elsewhere > 0 && <p className="event-note" data-testid="polity-events-elsewhere">{t('polity.related.elsewhere', { count: found.elsewhere })}</p>}
    </div>
  );
}

/** The places as buttons by name; a place whose name cannot be shown is text, never an ID. Apart from its loader, for tests. */
export function PlaceItems({ names, more, onOpen, wantRef }: { names: readonly Named[] | null; more: number; onOpen: (id: string) => void; wantRef?: RefObject<string | null> }) {
  const { t } = useI18n();
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (wantRef && names) focusWanted(wantRef, list.current, 'polity-place-row');
  }, [names, wantRef]);
  if (!names) return <p data-testid="polity-places-loading">{t('event.names.loading')}</p>;
  return (
    <ul className="event-related-list" ref={list} data-testid="polity-places-list">
      {names.map((n) => (
        <li key={n.id}>
          {n.names ? (
            <button type="button" className="event-related-button" data-testid="polity-place-row" data-id={n.id} onClick={() => onOpen(n.id)}>
              <SourceText text={n.names} />
            </button>
          ) : (
            <span className="event-name-missing" data-testid="polity-place-missing">{t('event.name.missing')}</span>
          )}
        </li>
      ))}
      {more > 0 && <li data-testid="polity-places-more">{t('event.names.more', { count: more })}</li>}
    </ul>
  );
}

function PlacesFound({ found, onOpen, wantRef }: { found: Found; onOpen: (id: string) => void; wantRef: RefObject<string | null> }) {
  const { t } = useI18n();
  const { shown, more } = relatedPlaces(found.events);
  const names = useNames(shown);
  const none = shown.length === 0;
  useEffect(() => {
    if (none) wantRef.current = null; // no row to return to: focus stays on the name
  }, [none, wantRef]);
  if (none) return <p data-testid="polity-places-empty">{t('polity.related.places.empty')}</p>;
  return <PlaceItems names={names} more={more} onOpen={onOpen} wantRef={wantRef} />;
}

/**
 * The two disclosures of the selected polity's row: entity `e`, valid in `years`. After Back (#58 Q7) the
 * polity store's `reopen` names the list to open and the row to focus.
 */
export function RelatedLists({ e, years, deps }: { e: string; years: Years; deps?: RelatedDeps }) {
  const { lang, t } = useI18n();
  const { link, date } = useItemStore();
  const { state: polity, reopened } = usePolityStore();
  const [reopen] = useState<Reopen | null>(() => (polity.selected?.e === e ? polity.reopen : null));
  // Used once: a later mount (the detail gone and back, a slot Retry) opens nothing again.
  useEffect(() => {
    if (reopen) reopened();
  }, [reopen, reopened]);
  const [open, setOpen] = useState({ events: reopen?.list === 'events', places: reopen?.list === 'places' });
  // Once a list has been opened its lookup stays, so closing and opening it again loads nothing.
  const [asked, setAsked] = useState(reopen !== null);
  const wantRef = useRef<string | null>(reopen?.row ?? null);
  const { related, retry } = useRelatedOf(e, years, lang, asked, date, deps);
  const toggle = (list: Reopen['list']) => () => {
    setAsked(true);
    setOpen((o) => ({ ...o, [list]: !o[list] }));
  };
  const select = (list: Reopen['list']) => (id: string) => {
    const saved = polity.selected;
    link(id, 'panel', saved ? { back: { polity: saved, list, row: id } } : {});
  };
  return (
    <div className="polity-related" data-testid="polity-related">
      <Disclosure label={t('polity.related.events')} open={open.events} onToggle={toggle('events')} testId="polity-events">
        <Status related={related} retry={retry} testId="polity-events">
          {(found) => <EventsFound found={found} years={years} onOpen={select('events')} wantRef={wantRef} />}
        </Status>
      </Disclosure>
      <Disclosure label={t('polity.related.places')} open={open.places} onToggle={toggle('places')} testId="polity-places">
        <Status related={related} retry={retry} testId="polity-places">
          {(found) => <PlacesFound found={found} onOpen={select('places')} wantRef={wantRef} />}
        </Status>
      </Disclosure>
    </div>
  );
}
