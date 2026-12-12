import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DetailShard } from '@diorama/schema';
import type { Lang } from '@diorama/time';
import { details } from '../../data/details';
import { lookupAnswer, type LookupOptions } from '../../data/lookup';
import type { LookupAnswer, LookupItem, LookupOut, LookupWithin } from '../../data/protocol';
import { useI18n } from '../../i18n/I18n';
import { limited, useNames, type Named } from '../event/names';
import { uniqueRelated } from '../event/related';
import { useItemStore } from '../event/store';
import { historyNeedle, sortHistory } from '../place/history';
import { EventRows } from '../place/rows';
import { SourceText } from '../SourceText';
import { formatYears } from './format';

/**
 * A polity's related events and the places of those events (#58 PR 3, PRD-GEO-05), under its facts.
 *
 * - Two disclosures, closed at first. Nothing loads until the reader opens one: then the entity's own
 *   detail shard, and one worker `lookup` over its `relatedEvents`, which both lists share.
 * - The lookup holds only the selected row's years (Q3 of 12-12): at most `RELATED_CHUNKS` chunks and
 *   `RELATED_ROWS` rows, nearest the map's date, then a note "N more in other periods". It is a note,
 *   not "Load more": the plan names no way to page through a polity's other periods.
 * - The places are the distinct `placeId`s of those rows (Q1 of 12-12): entity records carry no places.
 *   At most `NAME_LIMIT` are named, from their own shards, then "and N more".
 * - A row selects its event or place as a panel selection, so focus moves to its title. There is no
 *   Back to the polity: Back (#58 Q7) returns only from an event to the place whose history opened it.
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
 * the map's date held inside them.
 */
export function withinYears(years: Years, date: number): LookupWithin {
  const end = years.last + 1;
  const near = Math.min(Math.max(historyNeedle(date), years.start), end);
  return { start: years.start, end, near, chunks: RELATED_CHUNKS, rows: RELATED_ROWS };
}

/** What a polity's lookup found: no entity record (12 relation-only IDs have none), or the rows, oldest first. */
export type Related = { kind: 'missing' } | { kind: 'found'; events: LookupOut[]; more: number };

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
  const items = uniqueRelated(detail.relatedEvents);
  if (items.length === 0) return { kind: 'found', events: [], more: 0 };
  const answer = await deps.lookup(items, lang, { reload: options.reload === true, signal: options.signal, within });
  return { kind: 'found', events: sortHistory(answer.events), more: answer.more };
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

/** What the hook loads: nothing (null) until a list has been opened, then the entity, row years, language and attempt. */
export function relatedRequest(asked: boolean, e: string, years: Years, lang: Lang, attempt: number): { e: string; start: number; last: number; lang: Lang; attempt: number } | null {
  return asked ? { e, start: years.start, last: years.last, lang, attempt } : null;
}

/**
 * The related events of `e` in `years`, loaded only once `asked` is true. A new row, a new language or
 * Retry loads again; the older lookup is aborted and its answer dropped.
 */
export function useRelatedOf(e: string, years: Years, lang: Lang, asked: boolean, date: () => number, deps: RelatedDeps = APP_DEPS): { related: RelatedState; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const { start, last } = years;
  const request = useMemo(() => relatedRequest(asked, e, { start, last }, lang, attempt), [asked, e, start, last, lang, attempt]);
  const [answer, setAnswer] = useState<{ key: typeof request; value: Related | null } | null>(null);
  const when = useRef(date);
  useLayoutEffect(() => {
    when.current = date;
  });
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const within = withinYears({ start: request.start, last: request.last }, when.current());
    loadRelated(request.e, within, request.lang, deps, { reload: request.attempt > 0, signal: controller.signal }).then(
      (value) => {
        if (!controller.signal.aborted) setAnswer({ key: request, value });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn(`DIORAMA: the related events of ${request.e} could not be loaded`, error);
        setAnswer({ key: request, value: null });
      },
    );
    return () => controller.abort();
  }, [request, deps]);
  const related = request !== null && answer !== null && answer.key === request ? answer.value : undefined;
  return { related, retry: () => setAttempt((a) => a + 1) };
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
export function Status({ related, retry, testId, children }: { related: RelatedState; retry: () => void; testId: string; children: (found: Extract<Related, { kind: 'found' }>) => ReactNode }) {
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

/** The rows, or "no related events" for these years, then "N more in other periods". Apart from its lookup, for tests. */
export function EventsFound({ found, years, onOpen }: { found: Extract<Related, { kind: 'found' }>; years: Years; onOpen: (id: string) => void }) {
  const { lang, t } = useI18n();
  return (
    <>
      {found.events.length > 0 ? (
        <EventRows events={found.events} onOpen={onOpen} testId="polity-event-row" whenTestId="polity-event-when" />
      ) : (
        <p data-testid="polity-events-empty">{t('polity.related.empty', { years: formatYears(years, lang, t) })}</p>
      )}
      {found.more > 0 && <p className="event-note" data-testid="polity-events-more">{t('polity.related.more', { count: found.more })}</p>}
    </>
  );
}

/** The places as buttons by name; a place whose name cannot be shown is text, never an ID. Apart from its loader, for tests. */
export function PlaceItems({ names, more, onOpen }: { names: readonly Named[] | null; more: number; onOpen: (id: string) => void }) {
  const { t } = useI18n();
  if (!names) return <p data-testid="polity-places-loading">{t('event.names.loading')}</p>;
  return (
    <ul className="event-related-list" data-testid="polity-places-list">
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

function PlacesFound({ found, onOpen }: { found: Extract<Related, { kind: 'found' }>; onOpen: (id: string) => void }) {
  const { t } = useI18n();
  const { shown, more } = relatedPlaces(found.events);
  const names = useNames(shown);
  if (shown.length === 0) return <p data-testid="polity-places-empty">{t('polity.related.places.empty')}</p>;
  return <PlaceItems names={names} more={more} onOpen={onOpen} />;
}

/** The two disclosures of the selected polity's row: entity `e`, valid in `years`. */
export function RelatedLists({ e, years, deps }: { e: string; years: Years; deps?: RelatedDeps }) {
  const { lang, t } = useI18n();
  const { link, date } = useItemStore();
  const [open, setOpen] = useState({ events: false, places: false });
  // Once a list has been opened its lookup stays, so closing and opening it again loads nothing.
  const [asked, setAsked] = useState(false);
  const { related, retry } = useRelatedOf(e, years, lang, asked, date, deps);
  const toggle = (list: 'events' | 'places') => () => {
    setAsked(true);
    setOpen((o) => ({ ...o, [list]: !o[list] }));
  };
  const select = (id: string) => link(id, 'panel');
  return (
    <div className="polity-related" data-testid="polity-related">
      <Disclosure label={t('polity.related.events')} open={open.events} onToggle={toggle('events')} testId="polity-events">
        <Status related={related} retry={retry} testId="polity-events">
          {(found) => <EventsFound found={found} years={years} onOpen={select} />}
        </Status>
      </Disclosure>
      <Disclosure label={t('polity.related.places')} open={open.places} onToggle={toggle('places')} testId="polity-places">
        <Status related={related} retry={retry} testId="polity-places">
          {(found) => <PlacesFound found={found} onOpen={select} />}
        </Status>
      </Disclosure>
    </div>
  );
}
