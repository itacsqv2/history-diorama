import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type Ref } from 'react';
import { DOMAINS, REGIONS, type DetailRecordOf, type DetailShard, type SourceRef } from '@diorama/schema';
import { creditEntries, type CreditEntry } from '../../credits/entries';
import type { LookupOut } from '../../data/protocol';
import { useI18n } from '../../i18n/I18n';
import type { MessageKey, Translate } from '../../i18n/catalogue';
import { ExternalLink, SafeLink, useSources, wikidataItemUrl } from '../links';
import { pickLabel } from '@diorama/schema/labels';
import { fill } from '../polity/PolityPanel';
import { usePolityStore } from '../polity/store';
import { Photo } from '../Photo';
import { SourceText } from '../SourceText';
import { calendarKey as calendarKeyOf, eventWhen, formatPoint } from './format';
import { limited, useNames, type Named } from './names';
import { uniqueRelated, useRelated } from './related';
import { shownStack, useItemStore, type ItemStore, type LoadExtra, type PlaceStack } from './store';

/**
 * The selected event at the top of the panel (#57, design 2 "Selecting"): title, description, domain,
 * region, "When" at the source's precision with its note and original calendar, "Where" with the
 * place's name, the people and polities by name, the related events as buttons that select them, the
 * sources with links, and the verification mark. An earthquake NOAA lists shows its magnitude and deaths
 * (#120). Every string from the data goes through `SourceText`, as React
 * text, never HTML (design 3.11, AC-25). A place shows its name here and the place view below it, a lazy
 * chunk of its own (#58). "Where" is a button to the event's place, and an event a place's history
 * opened offers Back to that place (one level, Q7).
 *
 * The panel is a lazy chunk, loaded on the first event or place selection (design 3.9).
 */

type EventRecord = DetailRecordOf['event'];

const VERIFICATION_KEYS: Record<string, MessageKey> = {
  unreviewed: 'event.verification.unreviewed',
  'cross-checked': 'event.verification.cross-checked',
  reviewed: 'event.verification.reviewed',
  disputed: 'event.verification.disputed',
};

/** A catalogue word for a known slug; an unknown one is shown as it is, in English. */
function Slug({ value, known, prefix }: { value: string; known: readonly string[]; prefix: 'domain' | 'region' }) {
  const { t } = useI18n();
  return known.includes(value) ? t(`${prefix}.${value}` as MessageKey) : <span lang="en">{value}</span>;
}

export function SourceLine({ cite, entry }: { cite: SourceRef; entry: CreditEntry | null }) {
  const { t } = useI18n();
  const item = cite.sourceId === 'src:wikidata' && cite.locator !== undefined ? wikidataItemUrl(cite.locator) : null;
  const source = entry
    ? fill(t, 'event.source.line', {
        source: <SafeLink url={entry.url} lang="en">{entry.name}</SafeLink>,
        version: <span lang="en">{entry.version}</span>,
        licence: <SafeLink url={entry.licence.url} lang="en">{entry.licence.name}</SafeLink>,
      })
    : <span lang="en">{cite.sourceId}</span>;
  return (
    <li>
      {source}
      {item ? (
        <span className="event-locator" data-testid="event-source-item">
          {fill(t, 'event.source.wikidata', { item: <ExternalLink href={item}><SourceText plain={cite.locator} /></ExternalLink> })}
        </span>
      ) : (
        cite.locator !== undefined && (
          <span className="event-locator">{fill(t, 'event.source.locator', { locator: <SourceText plain={cite.locator} /> })}</span>
        )
      )}
    </li>
  );
}

function Sources({ cites }: { cites: readonly SourceRef[] }) {
  const records = useSources(true);
  const datasets = records ? creditEntries(records).datasets : null;
  return (
    <ul className="event-sources" data-testid="event-sources">
      {cites.map((cite, i) => (
        <SourceLine key={i} cite={cite} entry={datasets?.find((d) => d.id === cite.sourceId) ?? null} />
      ))}
    </ul>
  );
}

/** One name from another record's shard, or "name not available"; never an ID. */
function Name({ named }: { named: Named }) {
  const { t } = useI18n();
  if (named.names) return <SourceText text={named.names} testId="event-name" />;
  return <span className="event-name-missing" data-testid="event-name-missing">{t('event.name.missing')}</span>;
}

/**
 * A list of names, then "and N more"; null while they load. With `onOpen`, each name that shows is a
 * button that opens its record (#151: a person opens from an event or a place). Apart from its loader, for tests.
 */
export function NameItems({ names, more, testId, onOpen }: { names: readonly Named[] | null; more: number; testId: string; onOpen?: (id: string) => void }) {
  const { t } = useI18n();
  if (!names) return <span data-testid={`${testId}-loading`}>{t('event.names.loading')}</span>;
  return (
    <ul className="event-names" data-testid={testId}>
      {names.map((n) => (
        <li key={n.id}>
          {onOpen && n.names ? (
            <button type="button" className="event-related-button" data-testid={`${testId}-button`} data-id={n.id} onClick={() => onOpen(n.id)}>
              <Name named={n} />
            </button>
          ) : (
            <Name named={n} />
          )}
        </li>
      ))}
      {more > 0 && <li data-testid={`${testId}-more`}>{t('event.names.more', { count: more })}</li>}
    </ul>
  );
}

/** The people or polities of an event by name: at most `NAME_LIMIT`, then "and N more". */
function NameList({ ids, testId, onOpen }: { ids: readonly string[]; testId: string; onOpen?: (id: string) => void }) {
  const { shown, more } = limited(ids);
  return <NameItems names={useNames(shown)} more={more} testId={testId} onOpen={onOpen} />;
}

/**
 * The place's name, as a button that opens the place view, when the event has a place (#58); else, and
 * while it loads, the point or the area.
 */
function Where({ record }: { record: EventRecord }) {
  const { lang, t } = useI18n();
  const { link } = useItemStore();
  const g = record.geometry;
  const point = g.type === 'Point' ? formatPoint(g.coordinates as [number, number], lang, t) : t('event.where.area');
  const place = useNames(record.placeId === undefined ? [] : [record.placeId]);
  return <WhereText point={point} named={place?.[0]} onOpen={(id) => link(id, 'panel')} />;
}

/** "Where" from its parts: a button with the place's name, else the point and, for a missing name, a note. For tests. */
export function WhereText({ point, named, onOpen }: { point: string; named: Named | undefined; onOpen: (id: string) => void }) {
  const { t } = useI18n();
  if (named?.names) {
    const id = named.id;
    return (
      <button type="button" className="event-related-button" data-testid="event-place-button" data-id={id} onClick={() => onOpen(id)}>
        <SourceText text={named.names} testId="event-place" />
      </button>
    );
  }
  return (
    <>
      {point}
      {named && <span className="event-note" data-testid="event-place-missing">{t('event.name.missing')}</span>}
    </>
  );
}

/**
 * The related events as buttons (#57 PR 2), under their heading. A button selects that event as a panel
 * selection, so focus moves to its title (#78). Retry keeps focus in this block, which stays while its
 * content changes. An empty answer shows nothing, heading included; if focus was in the block then, it
 * moves to the event title (`onGone`), never to the page.
 */
function Related({ related, onGone }: { related: DetailShard['relatedEvents']; onGone: () => void }) {
  const { lang, t } = useI18n();
  const { link } = useItemStore();
  const box = useRef<HTMLDivElement>(null);
  // Chrome fires no blur when a focused element is removed, so this stays true when the block goes.
  const inside = useRef(false);
  const items = useMemo(() => uniqueRelated(related), [related]);
  const { events, retry } = useRelated(items, lang);
  const empty = items.length === 0 || events?.length === 0;
  useEffect(() => {
    if (!empty || !inside.current) return;
    inside.current = false;
    onGone();
  }, [empty, onGone]);
  if (empty) return null;
  return (
    <>
      <h4 className="event-sources-heading">{t('event.related')}</h4>
      <RelatedItems
        ref={box}
        onFocusInside={(isInside) => (inside.current = isInside)}
        events={events}
        onSelect={(id) => link(id, 'panel')}
        onRetry={() => {
          box.current?.focus(); // the button goes; focus stays in the block, never on the page
          retry();
        }}
      />
    </>
  );
}

/**
 * The related-event block: loading (`events` undefined), failed with Retry (null), or the buttons. Apart
 * from its lookup, for tests.
 */
export function RelatedItems({ events, onSelect, onRetry, onFocusInside, ref }: {
  events: readonly LookupOut[] | null | undefined;
  onSelect: (id: string) => void;
  onRetry: () => void;
  /** True when focus enters the block, false when it leaves for somewhere outside. */
  onFocusInside?: (inside: boolean) => void;
  ref?: Ref<HTMLDivElement>;
}) {
  const { lang, t } = useI18n();
  return (
    <div
      className="event-related"
      ref={ref}
      tabIndex={-1}
      data-testid="event-related"
      onFocus={() => onFocusInside?.(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onFocusInside?.(false);
      }}
    >
      {events === undefined ? (
        <p data-testid="event-related-loading">{t('event.related.loading')}</p>
      ) : events === null ? (
        <>
          <p data-testid="event-related-failed">{t('event.related.failed')}</p>
          <button type="button" className="polity-clear" data-testid="event-related-retry" onClick={onRetry}>
            {t('event.related.retry')}
          </button>
        </>
      ) : (
        <ul className="event-related-list">
          {events.map((e) => (
            <li key={e.id}>
              <button type="button" className="event-related-button" data-testid="event-related-button" data-id={e.id} onClick={() => onSelect(e.id)}>
                {e.title !== null && e.titleLang !== null ? <SourceText text={{ [e.titleLang]: e.title }} /> : t('event.untitled')}
                <span className="event-note">{eventWhen(e, lang, t).text}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function EventFacts({ record, related, focusTitle }: { record: EventRecord; related: DetailShard['relatedEvents']; focusTitle: () => void }) {
  const { lang, t } = useI18n();
  const { link } = useItemStore();
  const when = eventWhen(record, lang, t);
  const calendarKey = record.calendarNote === undefined ? undefined : calendarKeyOf(record.calendarNote);
  const verificationKey = VERIFICATION_KEYS[record.verification];
  useEffect(() => {
    if (record.calendarNote !== undefined && !calendarKey) console.warn(`DIORAMA: unknown calendar note on ${record.id}`);
  }, [record, calendarKey]);
  return (
    <>
      {/* The sources come first, in the DOM as on screen: the phone sheet is short, and CSS `order` would split the reading and focus order from what is seen (1.3.2, 2.4.3; #209). */}
      <h4 className="event-sources-heading">{t('event.sources')}</h4>
      <Sources cites={record.sources} />
      {/* The photo comes after the sources: on a phone it must not push them below the fold (#209, #167). The photo and the
          related list are keyed on the record so a new event resets them; each key has its own prefix, because two siblings
          with the same key break React's reconciliation and kept the last event's photo on screen (#325). */}
      <Photo key={`photo:${record.id}`} photo={record.photo} photos={record.photos} id={record.id} name={pickLabel(record.title, lang)?.text ?? null} />
      <dl className="event-facts">
        <dt>{t('event.domain')}</dt>
        <dd data-testid="event-domain"><Slug value={record.domain} known={DOMAINS} prefix="domain" /></dd>
        <dt>{t('event.region')}</dt>
        <dd data-testid="event-region"><Slug value={record.region} known={REGIONS} prefix="region" /></dd>
        <dt>{t('event.when')}</dt>
        <dd data-testid="event-when">
          <span data-testid="event-when-text">{when.text}</span>
          {when.note && <span className="event-note" data-testid="event-when-note">{when.note}</span>}
          {record.uncertainty !== undefined && record.uncertainty > 0 && (
            <span className="event-note" data-testid="event-uncertainty">{t('event.when.uncertainty', { years: record.uncertainty })}</span>
          )}
          {calendarKey && <span className="event-note" data-testid="event-calendar">{t(calendarKey)}</span>}
        </dd>
        <dt>{t('event.where')}</dt>
        <dd data-testid="event-where"><Where record={record} /></dd>
        {typeof record.earthquake === 'object' && record.earthquake !== null && (
          <>
            <dt>{t('event.earthquake')}</dt>
            <dd data-testid="event-earthquake">{earthquakeLine(record.earthquake, t)}</dd>
          </>
        )}
        {record.personIds.length > 0 && (
          <>
            <dt>{t('event.people')}</dt>
            <dd><NameList ids={record.personIds} testId="event-people" onOpen={(id) => link(id, 'panel')} /></dd>
          </>
        )}
        {record.entityIds.length > 0 && (
          <>
            <dt>{t('event.polities')}</dt>
            <dd><NameList ids={record.entityIds} testId="event-polities" /></dd>
          </>
        )}
        <dt>{t('event.verification')}</dt>
        <dd data-testid="event-verification">
          <span className={`verification-mark verification-${verificationKey ? record.verification : 'unknown'}`} aria-hidden="true" />
          {verificationKey ? t(verificationKey) : <span lang="en">{record.verification}</span>}
        </dd>
      </dl>
      <Related key={`related:${record.id}`} related={related} onGone={focusTitle} />
    </>
  );
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * "Magnitude 8.3 · 5,000 deaths" (#120), numbers written for the language. A missing value, or one that
 * is not a finite number (deaths also not negative), is "unknown", never "NaN". The app does not validate
 * data at runtime (design 3.3), so this reads the field defensively.
 */
export function earthquakeLine(quake: { magnitude?: unknown; deaths?: unknown }, t: Translate): string {
  const magnitude = finite(quake.magnitude)
    ? t('event.earthquake.magnitude', { value: quake.magnitude })
    : t('event.earthquake.magnitude.unknown');
  const deaths = finite(quake.deaths) && quake.deaths >= 0
    ? t('event.earthquake.deaths', { count: quake.deaths })
    : t('event.earthquake.deaths.unknown');
  return t('event.earthquake.line', { magnitude, deaths });
}

/** What "Next place here" links: the next place by ID, wrapping, with the stack and focus kept on the button. */
export function nextInStack(stack: PlaceStack, full: PlaceStack = stack): { id: string; extra: LoadExtra } {
  const id = stack.ids[(stack.index + 1) % stack.ids.length];
  // The load keeps the full stack the map read, so a later date shows the places it hid again.
  return { id, extra: { stack: { ...full, index: Math.max(0, full.ids.indexOf(id)) }, focusStack: true } };
}

/**
 * True when "Next place here" had focus and its line has gone (the date hid a place, or the selection
 * changed) with focus left on the page: the title then takes it, so focus never drops to the page (#78).
 */
export function refocusAfterLine(lineShown: boolean, hadFocus: boolean, active: Element | null, body: Element | null): boolean {
  return !lineShown && hadFocus && (active === null || active === body);
}

/**
 * "1 of N places at this point" and "Next place here" (#123), for a place the map picked from a stack of
 * 2 or more squares that share a point. The button opens the next place by ID, wrapping, as a repeated
 * click on the point does; that place then shows the line again, with the button focused.
 */
export function PlaceStackLine({ id, stack, full, link, ref, onFocusChange }: { id: string; stack: PlaceStack | null; full?: PlaceStack | null; link: ItemStore['link']; ref?: Ref<HTMLButtonElement>; onFocusChange?: (focused: boolean) => void }) {
  const { t } = useI18n();
  const countId = useId();
  if (!stack || stack.ids.length < 2 || stack.ids[stack.index] !== id) return null;
  const next = nextInStack(stack, full ?? stack);
  return (
    <div className="place-stack event-head" data-testid="place-stack">
      <p id={countId} data-testid="place-stack-count">{t('place.stack.count', { index: stack.index + 1, count: stack.ids.length })}</p>
      <button type="button" className="polity-clear" ref={ref} data-testid="place-stack-next" aria-describedby={countId} data-id={next.id} onClick={() => link(next.id, 'panel', next.extra)} onFocus={() => onFocusChange?.(true)} onBlur={() => onFocusChange?.(false)}>
        {t('place.stack.next')}
      </button>
    </div>
  );
}

type PlaceView = ComponentType<{ detail: Extract<DetailShard, { kind: 'place' }>; focusRow: string | null; focusRequest: number; focusTitle: () => void }>;

/**
 * The row Back to a polity focuses (#58 PR 3): the one that opened the item, while the date `t` is still in
 * the saved row's years; else none, since the map moves the selection to the row at `t`.
 */
export function backRow(back: { polity: { detail: { years: { start: number; last: number } } | null }; row: string }, t: number): string | null {
  const years = back.polity.detail?.years;
  const year = Math.floor(t);
  return years && year >= years.start && year <= years.last ? back.row : null;
}

/** The place view's chunk (#58). */
export const importPlaceView = (): Promise<{ PlaceDetails: PlaceView }> => import('../place/index');

type PersonView = ComponentType<{ detail: Extract<DetailShard, { kind: 'person' }> }>;

/** The person view's chunk (#151). */
export const importPersonView = (): Promise<{ PersonDetails: PersonView }> => import('../person/index');

/**
 * Focus (design 3.6, #78): a keyboard or panel selection, Retry included, focuses the title. After Back
 * the place view then moves focus to the history row that opened the event (#58); Back to a polity
 * focuses its name, and its related list then moves focus to the row that opened the item (PR 3). Escape
 * inside the section, in any state, and the Clear button clear the selection and return focus to the
 * map. When the detail turns into the failure or unknown-ID note while focus was inside, focus moves to
 * the note.
 */
export function EventDetails({ loadPlace = importPlaceView, loadPerson = importPersonView, year = null }: { loadPlace?: typeof importPlaceView; loadPerson?: typeof importPersonView; year?: number | null }) {
  const { t } = useI18n();
  const { state, clear, retry, link, date } = useItemStore();
  const { focusMap, select } = usePolityStore();
  const { selected, pending, failed, unresolved, focusRequest, focusRow, back, focusStack } = state;
  // A lazy of its own per mount: after a failed import the slot remounts this panel, so Retry imports afresh.
  const [Place] = useState(() => lazy(() => loadPlace().then((m) => ({ default: m.PlaceDetails }))));
  const [Person] = useState(() => lazy(() => loadPerson().then((m) => ({ default: m.PersonDetails }))));
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const note = useRef<HTMLParagraphElement>(null);
  const nextHere = useRef<HTMLButtonElement>(null);
  // Chrome fires no blur when a focused element is removed, so this stays true when the detail goes.
  const focusInside = useRef(false);

  // In the commit that shows the selection, before paint: after Back the button that had focus is gone,
  // and focus must never sit on the page while the history loads. The place view then moves it to the
  // row that opened the event.
  // After "Next place here" that button keeps focus in the next place, so the reader can press it again (#123).
  const focusNext = useRef(focusStack);
  useLayoutEffect(() => {
    focusNext.current = focusStack;
  });
  useLayoutEffect(() => {
    if (focusRequest === 0) return;
    if (focusNext.current && nextHere.current) nextHere.current.focus();
    else heading.current?.focus();
  }, [focusRequest]);
  const focusTitle = useCallback(() => heading.current?.focus(), []);

  // The places at the selected place's point that the map draws in `year` (#123).
  const stack = selected?.detail.kind === 'place' ? shownStack(state.stack, year) : null;
  const lineShown = !!stack && stack.ids[stack.index] === selected?.id;
  // Chrome fires no blur when the focused button is removed, so this stays true when the line goes.
  const onNext = useRef(false);
  useLayoutEffect(() => {
    if (lineShown) return;
    if (refocusAfterLine(lineShown, onNext.current, document.activeElement, document.body)) heading.current?.focus();
    onNext.current = false;
  }, [lineShown]);

  const noted = failed !== null || unresolved !== null;
  useEffect(() => {
    if (noted && focusInside.current) note.current?.focus();
  }, [noted]);

  if (!selected && !pending && !noted) return null;

  const clearAndReturn = () => {
    clear();
    focusInside.current = false;
    focusMap.current?.();
  };

  const record = selected?.detail.kind === 'event' ? selected.detail.record : null;
  const place = selected?.detail.kind === 'place' ? selected.detail.record : null;
  const person = selected?.detail.kind === 'person' ? selected.detail.record : null;

  return (
    <section
      className="panel-section event"
      aria-labelledby={headingId}
      data-testid="event"
      onFocus={() => (focusInside.current = true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) focusInside.current = false;
      }}
      onKeyDown={(e) => {
        // Escape clears in every state: a detail, the loading text, the failure notice and the unknown-ID note.
        if (e.key !== 'Escape') return;
        e.preventDefault();
        clearAndReturn();
      }}
    >
      <h2 id={headingId} className="event-head">{t(place ? 'place.heading' : person ? 'person.heading' : 'event.heading')}</h2>
      {selected ? (
        <>
          {back && ('polity' in back || record) && (
            <button
              type="button"
              className="polity-clear event-head"
              data-testid="event-back"
              onClick={() => ('polity' in back ? select(back.polity, 'keyboard', { list: back.list, row: backRow(back, date()) }) : link(back.place, 'panel', { focusRow: back.row }))}
            >
              {t('polity' in back ? 'event.back.polity' : 'event.back')}
            </button>
          )}
          <SourceText
            as="h3"
            className="event-title event-head"
            ref={heading}
            tabIndex={-1}
            testId="event-title"
            text={record ? record.title : (place ?? person)?.names}
            empty={t('event.untitled')}
          />
          {place && lineShown && <PlaceStackLine id={selected.id} stack={stack} full={state.stack} link={link} ref={nextHere} onFocusChange={(f) => (onNext.current = f)} />}
          {record && (
            <>
              <SourceText as="p" className="event-description" testId="event-description" text={record.description} />
              <EventFacts record={record} related={selected.detail.relatedEvents} focusTitle={focusTitle} />
            </>
          )}
          {selected.detail.kind === 'place' && (
            <Suspense fallback={<p data-testid="place-loading">{t('event.loading')}</p>}>
              <Place key={selected.id} detail={selected.detail} focusRow={focusRow} focusRequest={focusRequest} focusTitle={focusTitle} />
            </Suspense>
          )}
          {selected.detail.kind === 'person' && (
            <Suspense fallback={<p data-testid="person-loading">{t('event.loading')}</p>}>
              <Person key={selected.id} detail={selected.detail} />
            </Suspense>
          )}
          <button type="button" className="polity-clear" onClick={clearAndReturn} data-testid="event-clear">
            {t('event.clear')}
          </button>
        </>
      ) : pending ? (
        <p data-testid="event-loading">{t('event.loading')}</p>
      ) : failed ? (
        <div className="event-failed">
          <p ref={note} tabIndex={-1} data-testid="event-failed">{t('event.failed')}</p>
          <button type="button" className="polity-clear" onClick={retry} data-testid="event-retry">
            {t('event.retry')}
          </button>
        </div>
      ) : (
        unresolved !== null && (
          <p className="polity-gone" ref={note} tabIndex={-1} data-testid="event-unresolved">
            {fill(t, 'event.unresolved', { id: <SourceText as="code" plain={unresolved.slice(0, 200)} /> })}
          </p>
        )
      )}
    </section>
  );
}
