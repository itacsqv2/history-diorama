import { useEffect, useState } from 'react';
import type { DetailShard } from '@diorama/schema';
import { pickLabel } from '@diorama/schema/labels';
import { useI18n } from '../../i18n/I18n';
import { calendarKey, eventWhen } from '../event/format';
import { useNames, type Named } from '../event/names';
import { useItemStore } from '../event/store';
import { fill } from '../polity/PolityPanel';
import { Photo } from '../Photo';
import { SourceText } from '../SourceText';
import { historyNeedle, useHistory } from '../place/history';
import { HistoryItems, WikidataSources } from '../place/PlaceDetails';

/**
 * The person view (#151, PRD-TRU-01, PRD-TRU-02): under the person's name (the event panel's `h3`),
 * birth and death at the source's precision with the precision note, each with its place as a button
 * that opens the place, the Wikidata item with the `src:wikidata` record, then the person's events as
 * buttons (the place history's block and its pages). A person record carries no `sources` of its own: it
 * is a Wikidata item, as a place is. Every string from the data goes through `SourceText`.
 *
 * A lazy chunk of its own (design 3.9), loaded on the first person selection.
 */

type PersonDetail = Extract<DetailShard, { kind: 'person' }>;

/** A birth or death as the record holds it: a decimal year and its precision in years (design 3.2). */
export type DatedValue = { value: number; precisionYears: number; calendarNote?: string };

/** A dated value the panel can write: finite numbers and a positive precision. Anything else counts as missing. */
export function usableDate(v: unknown): DatedValue | null {
  if (typeof v !== 'object' || v === null) return null;
  const { value, precisionYears, calendarNote } = v as Partial<DatedValue>;
  if (typeof value !== 'number' || !Number.isFinite(value) || typeof precisionYears !== 'number' || !Number.isFinite(precisionYears) || precisionYears <= 0) return null;
  return typeof calendarNote === 'string' ? { value, precisionYears, calendarNote } : { value, precisionYears };
}

/** One life date: the date at its precision and its note, or "not in the data"; then its place. Apart from its loader, for tests. */
export function LifeDate({ date, testId, place, onOpen }: { date: unknown; testId: string; place: Named | undefined; onOpen: (id: string) => void }) {
  const { lang, t } = useI18n();
  const d = usableDate(date);
  const when = d ? eventWhen({ interval: { start: d.value }, precisionYears: d.precisionYears }, lang, t) : null;
  const note = d?.calendarNote;
  const noteKey = note === undefined ? undefined : calendarKey(note);
  useEffect(() => {
    if (note !== undefined && !noteKey) console.warn(`DIORAMA: unknown calendar note on ${testId}`);
  }, [note, noteKey, testId]);
  return (
    <>
      {when ? (
        <>
          <span data-testid={`${testId}-text`}>{when.text}</span>
          {when.note && <span className="event-note" data-testid={`${testId}-note`}>{when.note}</span>}
          {noteKey && <span className="event-note" data-testid={`${testId}-calendar`}>{t(noteKey)}</span>}
        </>
      ) : (
        <span className="event-name-missing" data-testid={`${testId}-missing`}>{t('person.date.missing')}</span>
      )}
      {place && (
        <span className="event-note" data-testid={`${testId}-place`}>
          {fill(t, 'person.place', {
            place: place.names ? (
              <button type="button" className="event-related-button" data-testid={`${testId}-place-button`} data-id={place.id} onClick={() => onOpen(place.id)}>
                <SourceText text={place.names} />
              </button>
            ) : (
              <span className="event-name-missing">{t('event.name.missing')}</span>
            ),
          })}
        </span>
      )}
    </>
  );
}

/** The place of a birth or death, named from its own shard; undefined with no place or while it loads. */
function usePlace(id: unknown): Named | undefined {
  const ids = typeof id === 'string' ? [id] : [];
  return useNames(ids)?.[0];
}

export function PersonDetails({ detail }: { detail: PersonDetail }) {
  const { lang, t } = useI18n();
  const { link, date } = useItemStore();
  const record = detail.record;
  const [near] = useState(() => historyNeedle(date()));
  const history = useHistory(detail, lang, near);
  const open = (id: string) => link(id, 'panel');
  const birthPlace = usePlace(record.birthPlaceId);
  const deathPlace = usePlace(record.deathPlaceId);
  return (
    <>
      {/*
        The sources come first, right under the name, as in the event and the place (#167, #209): on the phone sheet the
        dates (up to six lines with their notes and places) and the "Meanwhile" foot (#319) left no room for them above the
        fold (PRD-TRU-01). In the DOM as on screen (1.3.2, 2.4.3).
      */}
      <WikidataSources id={detail.id} testId="person-sources" heading="person.sources" />
      <dl className="event-facts">
        <dt>{t('person.born')}</dt>
        <dd data-testid="person-born"><LifeDate date={record.birth} testId="person-born" place={birthPlace} onOpen={open} /></dd>
        <dt>{t('person.died')}</dt>
        <dd data-testid="person-died"><LifeDate date={record.death} testId="person-died" place={deathPlace} onOpen={open} /></dd>
      </dl>
      {/* A portrait (#291) comes right under the dates, after the sources, so it never pushes them below the fold. */}
      <Photo key={record.id} photo={record.photo} photos={record.photos} id={record.id} name={pickLabel(record.names, lang)?.text ?? null} />
      <h4 className="event-sources-heading">{t('person.events')}</h4>
      <HistoryItems history={history} onOpen={open} testId="person-events" emptyKey="person.history.empty" />
    </>
  );
}
