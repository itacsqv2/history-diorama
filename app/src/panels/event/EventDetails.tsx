import { useEffect, useId, useRef } from 'react';
import { DOMAINS, REGIONS, type DetailRecordOf, type SourceRef } from '@diorama/schema';
import { creditEntries, type CreditEntry } from '../../credits/entries';
import { useI18n } from '../../i18n/I18n';
import type { MessageKey } from '../../i18n/catalogue';
import { ExternalLink, SafeLink, useSources, wikidataItemUrl } from '../links';
import { fill } from '../polity/PolityPanel';
import { usePolityStore } from '../polity/store';
import { SourceText } from '../SourceText';
import { eventWhen, formatPoint } from './format';
import { useItemStore } from './store';

/**
 * The selected event at the top of the panel (#57, design 2 "Selecting"): title, description, domain,
 * region, "When" at the source's precision with its note and original calendar, "Where", the sources
 * with links, and the verification mark. Every string from the data goes through `SourceText`, as React
 * text, never HTML (design 3.11, AC-25). A place shows its name only until the place view (#58).
 *
 * The panel is a lazy chunk, loaded on the first event or place selection (design 3.9).
 */

type EventRecord = DetailRecordOf['event'];

const CALENDAR_KEYS: Record<string, MessageKey> = {
  julian: 'event.calendar.julian',
  unstated: 'event.calendar.unstated',
};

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

function EventFacts({ record }: { record: EventRecord }) {
  const { lang, t } = useI18n();
  const when = eventWhen(record, lang, t);
  const calendarKey = record.calendarNote === undefined ? undefined : CALENDAR_KEYS[record.calendarNote];
  const verificationKey = VERIFICATION_KEYS[record.verification];
  const g = record.geometry;
  useEffect(() => {
    if (record.calendarNote !== undefined && !calendarKey) console.warn(`DIORAMA: unknown calendar note on ${record.id}`);
  }, [record, calendarKey]);
  return (
    <>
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
        <dd data-testid="event-where">{g.type === 'Point' ? formatPoint(g.coordinates as [number, number], lang, t) : t('event.where.area')}</dd>
        <dt>{t('event.verification')}</dt>
        <dd data-testid="event-verification">
          <span className={`verification-mark verification-${verificationKey ? record.verification : 'unknown'}`} aria-hidden="true" />
          {verificationKey ? t(verificationKey) : <span lang="en">{record.verification}</span>}
        </dd>
      </dl>
      <h4 className="event-sources-heading">{t('event.sources')}</h4>
      <Sources cites={record.sources} />
    </>
  );
}

/**
 * Focus (design 3.6, #78): a keyboard or panel selection, Retry included, focuses the title. Escape
 * inside the section, in any state, and the Clear button clear the selection and return focus to the
 * map. When the detail turns into the failure or unknown-ID note while focus was inside, focus moves to
 * the note.
 */
export function EventDetails() {
  const { t } = useI18n();
  const { state, clear, retry } = useItemStore();
  const { focusMap } = usePolityStore();
  const { selected, pending, failed, unresolved, focusRequest } = state;
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const note = useRef<HTMLParagraphElement>(null);
  // Chrome fires no blur when a focused element is removed, so this stays true when the detail goes.
  const focusInside = useRef(false);

  useEffect(() => {
    if (focusRequest > 0) heading.current?.focus();
  }, [focusRequest]);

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
      <h2 id={headingId}>{t(place ? 'place.heading' : 'event.heading')}</h2>
      {selected ? (
        <>
          <SourceText
            as="h3"
            className="event-title"
            ref={heading}
            tabIndex={-1}
            testId="event-title"
            text={record ? record.title : place?.names}
            empty={t('event.untitled')}
          />
          {record && (
            <>
              <SourceText as="p" className="event-description" testId="event-description" text={record.description} />
              <EventFacts record={record} />
            </>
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
