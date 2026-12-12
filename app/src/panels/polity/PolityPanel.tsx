import { Fragment, lazy, Suspense, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { yearLabel, type Lang } from '@diorama/time';
import { creditEntries, type CreditEntry } from '../../credits/entries';
import { useI18n } from '../../i18n/I18n';
import { BordersContext } from '../../state/layers';
import type { MessageKey, Translate } from '../../i18n/catalogue';
import type { MessageVars } from '../../i18n/format';
import { EventBoundary } from '../event/EventSlot';
import { useItemStore, type ItemAnnouncement } from '../event/store';
import { ExternalLink, useSources } from '../links';
import { SourceText } from '../SourceText';
import { formatYears, nameIn, wikidataUrl } from './format';
import { usePolityStore, type Announcement, type PolityDetail, type PolityName } from './store';

/**
 * The selected polity in the panel (issue #13, design 2 "Selecting"): its name in the reader's
 * language, the years its shape is valid, its border status, its source with licence and citation,
 * and its Wikidata link. Names and source text are data: they render as text, and text not in the
 * reader's language carries `lang` (design 3.10, AC-32). The map canvas has no per-label text for
 * assistive technology, so this is where a screen reader meets the polity names.
 */

/** The source record for a tile's dataset key: `ds` "cliopatria" is record `src:cliopatria`. */
function useSource(ds: string | null): CreditEntry | null {
  const records = useSources(ds !== null);
  if (ds === null || !records) return null;
  return creditEntries(records).datasets.find((d) => d.id === `src:${ds}`) ?? null;
}

/**
 * A name in the reader's language, or in English with a marker (AC-32). Only the name carries
 * `lang="en"` (WCAG 3.1.2): the marker and the hidden note are in the reader's language.
 */
export function Name({ name }: { name: PolityName }) {
  const { lang, t } = useI18n();
  const shown = nameIn(name, lang);
  if (!shown.fallback) return <span data-testid="polity-name-text">{shown.text}</span>;
  return (
    <>
      <span lang={shown.fallback} data-testid="polity-name-text">
        {shown.text}
      </span>
      <span className="lang-marker" aria-hidden="true" data-testid="polity-name-marker">
        {shown.fallback.toUpperCase()}
      </span>
      <span className="visually-hidden" data-testid="polity-name-fallback">
        {t('polity.fallback')}
      </span>
    </>
  );
}

/**
 * A catalogue message with elements in place of its `{slot}` variables, so names keep their own `lang`
 * and links stay links. Plain `vars` are filled in as text.
 */
export function fill(t: Translate, key: MessageKey, slots: Record<string, ReactNode>, vars: MessageVars = {}): ReactNode[] {
  const names = Object.keys(slots);
  const marks = Object.fromEntries(names.map((n, i) => [n, `\uE000${i}\uE000`]));
  return t(key, { ...vars, ...marks })
    .split(/\uE000(\d+)\uE000/)
    .map((part, i) => (i % 2 === 1 ? <Fragment key={i}>{slots[names[Number(part)]]}</Fragment> : part));
}

/** A catalogue message with a polity name in place of `{name}`. */
function WithName({ k, name, vars }: { k: MessageKey; name: PolityName; vars?: MessageVars }) {
  const { t } = useI18n();
  return <>{fill(t, k, { name: <Name name={name} /> }, vars)}</>;
}

const STATUS_KEYS: Record<string, MessageKey> = {
  approximate: 'polity.status.approximate',
  administered: 'polity.status.administered',
  claimed: 'polity.status.claimed',
  contested: 'polity.status.contested',
  unknown: 'polity.status.unknown',
};

function Facts({ detail }: { detail: PolityDetail }) {
  const { lang, t } = useI18n();
  const source = useSource(detail.ds);
  const statusKey = STATUS_KEYS[detail.status];
  const wikidata = wikidataUrl(detail.e);
  return (
    <dl className="polity-facts">
      <dt>{t('polity.years')}</dt>
      <dd data-testid="polity-years">{formatYears(detail.years, lang, t)}</dd>
      <dt>{t('polity.status')}</dt>
      <dd data-testid="polity-status">{statusKey ? t(statusKey) : <span lang="en">{detail.status}</span>}</dd>
      <dt>{t('polity.source')}</dt>
      <dd data-testid="polity-source">
        {source
          ? fill(t, 'polity.source.line', {
              source: source.url ? <ExternalLink href={source.url} lang="en">{source.name}</ExternalLink> : <span lang="en">{source.name}</span>,
              version: <span lang="en">{detail.v}</span>,
              licence: source.licence.url ? <ExternalLink href={source.licence.url} lang="en">{source.licence.name}</ExternalLink> : <span lang="en">{source.licence.name}</span>,
            })
          : fill(t, 'polity.source.raw', { source: <span lang="en">{detail.ds}</span>, version: <span lang="en">{detail.v}</span> })}
      </dd>
      {source?.citation && (
        <>
          <dt>{t('polity.citation')}</dt>
          <dd lang="en" data-testid="polity-citation">{source.citation}</dd>
        </>
      )}
      {wikidata && (
        <>
          <dt>{t('polity.wikidata')}</dt>
          <dd data-testid="polity-wikidata">
            <ExternalLink href={wikidata}>{detail.e.slice(3)}</ExternalLink>
          </dd>
        </>
      )}
    </dl>
  );
}

/** The related events and places (#58 PR 3): a lazy chunk, so its code stays out of the initial JS. */
const lazyRelated = () => lazy(() => import('./related').then((m) => ({ default: m.RelatedLists })));

/**
 * The related lists' slot. A failed chunk import shows "could not be loaded" with Retry, which imports
 * afresh (React caches a rejected `lazy`) and puts focus on the polity's name, since the button goes.
 */
function RelatedSlot({ e, years }: { e: string; years: PolityDetail['years'] }) {
  const { t } = useI18n();
  const [attempt, setAttempt] = useState(0);
  const [slot, setSlot] = useState(() => ({ attempt, Lists: lazyRelated() }));
  if (slot.attempt !== attempt) setSlot({ attempt, Lists: lazyRelated() });
  const { Lists } = slot;
  const fallback = (
    <div className="event-related">
      <p data-testid="polity-related-failed">{t('polity.related.failed')}</p>
      <button
        type="button"
        className="polity-clear"
        data-testid="polity-related-retry"
        onClick={(ev) => {
          ev.currentTarget.closest('section')?.querySelector<HTMLElement>('h3')?.focus();
          setAttempt((n) => n + 1);
        }}
      >
        {t('polity.related.retry')}
      </button>
    </div>
  );
  return (
    <EventBoundary resetKey={`${e}:${attempt}`} onError={() => {}} fallback={fallback}>
      <Suspense fallback={null}>
        <Lists key={e} e={e} years={years} />
      </Suspense>
    </EventBoundary>
  );
}

/**
 * What shows while a row's facts wait for a loaded tile (`selection.ts`). With borders hidden (#62 review
 * S1) no polity tile loads, so the wait would never end: the panel says the borders are hidden, and the
 * facts load once they are on again.
 */
export function PendingFacts() {
  const { t } = useI18n();
  const borders = useContext(BordersContext);
  if (!borders) return <p data-testid="polity-borders-hidden">{t('layers.bordersHidden')}</p>;
  return <p data-testid="polity-pending">{t('polity.pending')}</p>;
}

/**
 * The detail at the top of the panel. A keyboard selection moves focus to the name; Escape inside it
 * and the Clear button clear the selection and return focus to the map. When the date leaves the
 * polity's years, the detail gives way to a note saying so, and focus moves there if it was inside.
 */
export function PolityDetails() {
  const { lang, t } = useI18n();
  const { state, clear, focusMap } = usePolityStore();
  const { selected, gone, unresolved, focusRequest } = state;
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const goneRef = useRef<HTMLParagraphElement>(null);
  // Chrome fires no blur when a focused element is removed, so this stays true when the detail goes.
  const focusInside = useRef(false);

  useEffect(() => {
    if (focusRequest > 0) heading.current?.focus();
  }, [focusRequest]);

  useEffect(() => {
    if (gone && focusInside.current) goneRef.current?.focus();
  }, [gone]);

  if (!selected && !gone && unresolved === null) return null;

  const clearAndReturn = () => {
    clear();
    focusInside.current = false;
    focusMap.current?.();
  };

  return (
    <section
      className="panel-section polity"
      aria-labelledby={headingId}
      data-testid="polity"
      onFocus={() => (focusInside.current = true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) focusInside.current = false;
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !selected) return;
        e.preventDefault();
        clearAndReturn();
      }}
    >
      <h2 id={headingId}>{t('polity.heading')}</h2>
      {selected ? (
        <>
          <h3 className="polity-name" ref={heading} tabIndex={-1} data-testid="polity-name">
            <Name name={selected.name} />
          </h3>
          {selected.agg && (
            <p className="polity-agg" data-testid="polity-aggregate">
              {t('polity.aggregate')}
            </p>
          )}
          {selected.detail ? <Facts detail={selected.detail} /> : <PendingFacts />}
          {selected.detail && <RelatedSlot key={selected.e} e={selected.e} years={selected.detail.years} />}
          <button type="button" className="polity-clear" onClick={clearAndReturn} data-testid="polity-clear">
            {t('polity.clear')}
          </button>
        </>
      ) : gone ? (
        <p className="polity-gone" ref={goneRef} tabIndex={-1} data-testid="polity-gone">
          <WithName k="polity.gone" name={gone.name} vars={{ year: yearLabel(gone.year, lang) }} />
        </p>
      ) : (
        unresolved !== null && (
          <p className="polity-gone" data-testid="polity-unresolved">
            {fill(t, 'polity.unresolved', { id: <code>{unresolved}</code> })}
          </p>
        )
      )}
    </section>
  );
}

function announcement(a: Announcement, lang: Lang): { k: MessageKey; name?: PolityName; vars?: MessageVars } {
  if (a.kind === 'selected') return { k: 'polity.announce.selected', name: a.name };
  if (a.kind === 'renamed') return { k: 'polity.announce.renamed', name: a.name };
  if (a.kind === 'gone') return { k: 'polity.gone', name: a.name, vars: { year: yearLabel(a.year, lang) } };
  if (a.kind === 'unresolved') return { k: 'polity.unresolved', vars: { id: a.e } };
  return { k: 'polity.announce.cleared' };
}

/** How long the live region stays empty before new words, so the same words are announced again. */
export const ANNOUNCE_GAP_MS = 100;

type Said = { from: 'polity'; a: Announcement } | { from: 'item'; a: ItemAnnouncement };

function ItemWords({ a }: { a: ItemAnnouncement }) {
  const { t } = useI18n();
  if (a.kind === 'selected') return <>{fill(t, 'polity.announce.selected', { name: <SourceText text={a.title} empty={t('event.untitled')} /> })}</>;
  if (a.kind === 'unresolved') return <>{fill(t, 'event.unresolved', { id: <SourceText plain={a.id.slice(0, 200)} /> })}</>;
  return <>{t('polity.announce.cleared')}</>;
}

/**
 * The live region for selection changes, of a polity and of an event or place (#57): one region, so
 * the two never talk over each other, and the newest announcement wins. It sits outside the panel body,
 * which is hidden while the panel is collapsed, so the reader hears a cleared selection even then.
 * Polite: it never interrupts. The test ID keeps its #13 name.
 */
export function SelectionAnnouncer() {
  const { lang, t } = useI18n();
  const polity = usePolityStore().state.announce;
  const item = useItemStore().state.announce;
  // The newest of the two, derived when either store announces (React's "previous render" pattern).
  const [seen, setSeen] = useState({ polity, item, latest: null as Said | null });
  let latest = seen.latest;
  if (seen.polity !== polity || seen.item !== item) {
    if (item && item !== seen.item) latest = { from: 'item', a: item };
    else if (polity && polity !== seen.polity) latest = { from: 'polity', a: polity };
    setSeen({ polity, item, latest });
  }
  // Each announcement is a new object. The region empties, then takes the words on a later tick, so
  // selecting the same polity twice is heard twice.
  const [ready, setReady] = useState<Said | null>(null);
  useEffect(() => {
    if (!latest) return;
    const timer = setTimeout(() => setReady(latest), ANNOUNCE_GAP_MS);
    return () => clearTimeout(timer);
  }, [latest]);
  const shown = latest && ready === latest ? latest : null;
  const said = shown?.from === 'polity' ? announcement(shown.a, lang) : null;
  return (
    <div className="visually-hidden" role="status" aria-live="polite" data-testid="polity-announcer">
      {shown?.from === 'item' && <ItemWords a={shown.a} />}
      {said && (said.name ? <WithName k={said.k} name={said.name} vars={said.vars} /> : t(said.k, said.vars))}
    </div>
  );
}
