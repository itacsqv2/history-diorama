import { memo, useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from 'react';
import type { AreaOfInterest } from '@diorama/engine';
import { format } from '@diorama/time';
import type { Domain, Region, Verification } from '@diorama/schema';
import type { LoadStatus } from '../../data/eventLoad';
import { listsSnapshot, subscribeLists, type ListsView } from '../../data/lists';
import type { RowOut } from '../../data/protocol';
import { revealAt } from '../../data/reveal';
import type { MessageKey } from '../../i18n/catalogue';
import { useI18n } from '../../i18n/I18n';
import { eventWhen } from '../event/format';
import { useItemStore } from '../event/store';
import { LoadState, useEventLoad } from '../LoadState';
import { SourceText } from '../SourceText';
import { displayPrecision } from '../../timeline/scale';

/**
 * The "What is happening here" and "Meanwhile, around the world" sections of the panel (#154, design 2
 * "Meanwhile", PRD-MWA-01, 02, 05, TRU-02, 04). Each row is a button: the title with its fallback marker,
 * then the date at the source's precision, the region, the domain and the verification mark. A row opens
 * its event as a panel selection and moves the map to it; the zoom and the date stay (INV-1).
 *
 * The keys below are spelled out, so `@diorama/schema`'s lists stay out of the initial JS.
 */

export const REGION_KEYS: Record<Region, MessageKey> = {
  europe: 'region.europe',
  'west-asia-north-africa': 'region.west-asia-north-africa',
  'sub-saharan-africa': 'region.sub-saharan-africa',
  'central-asia': 'region.central-asia',
  'south-asia': 'region.south-asia',
  'east-asia': 'region.east-asia',
  'southeast-asia': 'region.southeast-asia',
  'northern-america': 'region.northern-america',
  'latin-america-caribbean': 'region.latin-america-caribbean',
  oceania: 'region.oceania',
};

const DOMAIN_KEYS: Record<Domain, MessageKey> = {
  politics: 'domain.politics',
  war: 'domain.war',
  science: 'domain.science',
  philosophy: 'domain.philosophy',
  religion: 'domain.religion',
  art: 'domain.art',
  economy: 'domain.economy',
  medicine: 'domain.medicine',
  technology: 'domain.technology',
  environment: 'domain.environment',
  'social-history': 'domain.social-history',
};

const VERIFICATION_KEYS: Record<Verification, MessageKey> = {
  unreviewed: 'lists.verification.unreviewed',
  'cross-checked': 'lists.verification.cross-checked',
  reviewed: 'lists.verification.reviewed',
  disputed: 'lists.verification.disputed',
};

export type ListName = 'here' | 'meanwhile';

/**
 * What a list shows besides its rows:
 * - `off`: events are turned off (#62);
 * - `rows`: its rows, also during a failure or a partial load, which the notice and the mark state;
 * - `loading`: the index, a required chunk or (below zoom 3) the region grid is loading;
 * - `empty`: everything loaded and this list has no row, while something else in the window does;
 * - `none`: nothing more, because the shared notice or note under "Here" already says it.
 */
export type ListShows = 'off' | 'rows' | 'loading' | 'empty' | 'none';

export function listShows(name: ListName, status: LoadStatus, view: ListsView, eventsOn: boolean): ListShows {
  if (!eventsOn) return 'off';
  if (view[name].length > 0) return 'rows';
  if (status === 'failed' || status === 'none' || status === 'empty' || status === 'partial') return 'none';
  if (status === 'loading') return 'loading';
  if (view.area === null) return view.grid === 'failed' ? 'none' : 'loading';
  return 'empty';
}

/** The line naming the area of a list: the centre's region or "On screen" for "Here"; the rest for "Meanwhile". */
export function areaText(name: ListName, area: AreaOfInterest | null, t: (key: MessageKey) => string): string | null {
  if (area === null) return null;
  if (name === 'here') return area.kind === 'region' ? t(REGION_KEYS[area.region]) : t('lists.area.view');
  return area.kind === 'region' ? t('lists.area.otherRegions') : t('lists.area.offView');
}

export function useLists(): ListsView {
  return useSyncExternalStore(subscribeLists, listsSnapshot, listsSnapshot);
}

/**
 * The area on the panel handle (lead's condition on D4): the panel starts collapsed, and the handle names
 * the area its lists cover, so a reader sees there is content without opening it.
 */
export const HandleArea = memo(function HandleArea({ eventsOn, deep = false }: { eventsOn: boolean; deep?: boolean }) {
  const { t } = useI18n();
  const { area, verified } = useLists();
  // Before 3400 BCE no area is named, whatever the last reply said (#272).
  const text = eventsOn && !deep ? areaText('here', area, t) : null;
  if (text === null) return null;
  // With "verified only" on (#156) the handle says so, so a reader with the panel closed knows why the map is sparse.
  return <span className="panel-area" data-testid="panel-area">{verified ? `${text} · ${t('lists.verifiedOnly')}` : text}</span>;
});

/** A row. Memoised: the shell re-renders on every date change, and a row whose props did not change stays. */
export const Row = memo(function Row({ row, onFocus, onBlur }: { row: RowOut; onFocus(id: string): void; onBlur(id: string, connected: boolean): void }) {
  const { lang, t } = useI18n();
  const { link } = useItemStore();
  const verificationKey = VERIFICATION_KEYS[row.verification];
  return (
    <li>
      <button
        type="button"
        className="list-row"
        data-testid="list-row"
        data-id={row.id}
        data-region={row.region}
        data-domain={row.domain}
        data-verification={row.verification}
        onClick={() => {
          revealAt([row.lon, row.lat], row.id);
          link(row.id, 'panel');
        }}
        onFocus={() => onFocus(row.id)}
        onBlur={(e) => onBlur(row.id, e.currentTarget.isConnected)}
      >
        <span className="list-row-title">
          {row.title !== null && row.titleLang !== null ? <SourceText text={{ [row.titleLang]: row.title }} /> : t('event.untitled')}
        </span>
        <span className="list-row-meta">
          <span data-testid="list-row-when">{eventWhen(row, lang, t).text}</span>
          <span data-testid="list-row-region">{REGION_KEYS[row.region] ? t(REGION_KEYS[row.region]) : row.region}</span>
          <span data-testid="list-row-domain">{DOMAIN_KEYS[row.domain] ? t(DOMAIN_KEYS[row.domain]) : row.domain}</span>
          <span data-testid="list-row-verification">
            <span className={`verification-mark verification-${verificationKey ? row.verification : 'unknown'}`} aria-hidden="true" />
            {verificationKey ? t(verificationKey) : row.verification}
          </span>
        </span>
      </button>
    </li>
  );
});

/** What a row tells its list about focus, so focus never drops to the page when the row leaves. */
interface RowFocus {
  onFocus(id: string): void;
  onBlur(id: string, connected: boolean): void;
}

/**
 * When the row that has focus leaves its list (the date or the camera moved), focus goes to the list's
 * heading, never to the page. `ListSections` calls this, since it stays mounted when a list empties and
 * its rows unmount.
 */
function useRowFocus(rows: readonly RowOut[], heading: RefObject<HTMLHeadingElement | null>): RowFocus {
  const focused = useRef<string | null>(null);
  const onFocus = useCallback((id: string) => {
    focused.current = id;
  }, []);
  // A row still on the page lost focus to something else; a removed row keeps its claim for the check below.
  const onBlur = useCallback((id: string, connected: boolean) => {
    if (connected && focused.current === id) focused.current = null;
  }, []);
  useLayoutEffect(() => {
    const id = focused.current;
    if (id === null || rows.some((r) => r.id === id)) return;
    focused.current = null;
    const active = document.activeElement;
    if (!active || active === document.body) heading.current?.focus();
  }, [rows, heading]);
  return useMemo(() => ({ onFocus, onBlur }), [onFocus, onBlur]);
}

const EMPTY_KEYS: Record<ListName, readonly [MessageKey, MessageKey]> = {
  here: ['lists.here.empty', 'lists.here.emptyVerified'],
  meanwhile: ['lists.meanwhile.empty', 'lists.meanwhile.emptyVerified'],
};

function ListBody({ name, shows, rows, focus, verified }: { name: ListName; shows: ListShows; rows: readonly RowOut[]; focus: RowFocus; verified: boolean }) {
  const { t } = useI18n();
  if (shows === 'off') return <p className="panel-note" data-testid={`list-${name}-off`}>{t('lists.eventsOff')}</p>;
  if (shows === 'loading') return <p className="panel-note" data-testid={`list-${name}-loading`}>{t('lists.loading')}</p>;
  // With "verified only" on (#156) an empty list is the filter's doing, not a gap in the data (INV-3).
  if (shows === 'empty') return <p className="panel-note" data-testid={`list-${name}-empty`}>{t(EMPTY_KEYS[name][verified ? 1 : 0])}</p>;
  if (shows !== 'rows') return null;
  if (name === 'meanwhile') {
    // "Meanwhile" is grouped by region, as the bands are: each group under its region's name and count.
    return (
      <div className="list-groups" data-testid="list-meanwhile">
        {byRegion(rows).map(([region, group]) => (
          <section key={region} className="list-group" aria-labelledby={`list-group-${region}`} data-testid="list-group" data-region={region}>
            <h3 id={`list-group-${region}`} className="list-group-heading">
              <span>{REGION_KEYS[region] ? t(REGION_KEYS[region]) : region}</span>
              <span className="list-group-count" data-testid="list-group-count">{t('lists.meanwhile.count', { n: group.length })}</span>
            </h3>
            <ul className="list-rows">
              {group.map((row) => <Row key={row.id} row={row} onFocus={focus.onFocus} onBlur={focus.onBlur} />)}
            </ul>
          </section>
        ))}
      </div>
    );
  }
  return (
    <ul className="list-rows" data-testid={`list-${name}`}>
      {rows.map((row) => <Row key={row.id} row={row} onFocus={focus.onFocus} onBlur={focus.onBlur} />)}
    </ul>
  );
}

/** Rows grouped by region, the groups in the order of their first row, so the most relevant region comes first. */
export function byRegion(rows: readonly RowOut[]): [Region, RowOut[]][] {
  const groups = new Map<Region, RowOut[]>();
  for (const row of rows) {
    const group = groups.get(row.region);
    if (group) group.push(row);
    else groups.set(row.region, [row]);
  }
  return [...groups];
}

/**
 * The header of the "Here and meanwhile" part of the panel (owner's request): "Meanwhile" with its count and the date. It
 * stays in sight while the reader scrolls (sticky at the top and the bottom of the panel's scroller), so a reader always
 * knows it is there, and a click or tap jumps to the "Meanwhile" list and focuses its heading. In the expanded panel it heads
 * the right-hand column.
 */
export const MeanwhileJump = memo(function MeanwhileJump({ t: year, span }: { t: number; span: number }) {
  const { lang, t } = useI18n();
  const view = useLists();
  return (
    <button
      type="button"
      className="panel-jump"
      data-testid="meanwhile-jump"
      onClick={() => {
        const heading = document.getElementById('list-meanwhile-heading');
        heading?.scrollIntoView({ block: 'start' });
        heading?.focus({ preventScroll: true });
      }}
    >
      <span className="panel-jump-label">{t('panel.meanwhile')}</span>
      <span className="panel-jump-count" data-testid="meanwhile-jump-count">{t('lists.meanwhile.count', { n: view.meanwhile.length })}</span>
      <span className="panel-jump-when" data-testid="meanwhile-jump-when">{format(year, displayPrecision(span), lang)}</span>
    </button>
  );
});

/**
 * Both sections. The events' load notice with Retry stays under "Here" (#59), and its one Retry reloads
 * whatever failed, the region grid included (D7). "Meanwhile" carries a "Partial" mark while data failed or
 * the cache dropped events (design 2, "Load failure"). Memoised: the shell re-renders on every date change,
 * and the sections re-render only when the lists, the load status, the language or `eventsOn` change.
 */
export const ListSections = memo(function ListSections({ eventsOn }: { eventsOn: boolean }) {
  const { t } = useI18n();
  const view = useLists();
  const status = useEventLoad();
  const hereHeading = useRef<HTMLHeadingElement>(null);
  const meanwhileHeading = useRef<HTMLHeadingElement>(null);
  const hereFocus = useRowFocus(view.here, hereHeading);
  const meanwhileFocus = useRowFocus(view.meanwhile, meanwhileHeading);
  // After a Retry that closes the events notice, focus goes to the section heading, never to the page (#59).
  const focusHere = useCallback(() => hereHeading.current?.focus(), []);
  const hereArea = eventsOn ? areaText('here', view.area, t) : null;
  const meanwhileArea = eventsOn ? areaText('meanwhile', view.area, t) : null;
  const partial = eventsOn && (status === 'failed' || status === 'partial');
  // "Verified only" (#156): a line under each heading, from the reply shown, so it always matches the rows.
  const verified = eventsOn && view.verified;
  const filterLine = (name: ListName) =>
    verified && <p className="list-area" data-testid={`list-${name}-verified`}>{t('lists.verifiedOnly')}</p>;
  return (
    <>
      <section className="panel-section" aria-labelledby="list-here-heading">
        <h2 ref={hereHeading} id="list-here-heading" tabIndex={-1} data-testid="panel-here">
          {t('panel.here')}
        </h2>
        {hereArea !== null && <p className="list-area" data-testid="list-here-area">{hereArea}</p>}
        {filterLine('here')}
        <LoadState focusAfter={focusHere} />
        <ListBody name="here" shows={listShows('here', status, view, eventsOn)} rows={view.here} focus={hereFocus} verified={verified} />
      </section>
      <section className="panel-section" aria-labelledby="list-meanwhile-heading">
        <h2 ref={meanwhileHeading} id="list-meanwhile-heading" tabIndex={-1} data-testid="panel-meanwhile">
          {t('panel.meanwhile')}
          {partial && <span className="list-partial" data-testid="list-meanwhile-partial">{t('lists.partial')}</span>}
        </h2>
        {meanwhileArea !== null && <p className="list-area" data-testid="list-meanwhile-area">{meanwhileArea}</p>}
        {filterLine('meanwhile')}
        <ListBody name="meanwhile" shows={listShows('meanwhile', status, view, eventsOn)} rows={view.meanwhile} focus={meanwhileFocus} verified={verified} />
      </section>
    </>
  );
});
