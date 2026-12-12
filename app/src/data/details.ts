import type { FetchJson } from '@diorama/engine';
import { DETAIL_KINDS, shardKey, type DetailShard } from '@diorama/schema';
import { DATA_ROOT } from '../map/eras';
import { fetchJsonFrom } from './fetchJson';

/**
 * The detail loader (#57, design 3.5 "Detail shards"). A selection, or a link's `sel`, loads the one
 * shard that holds its ID, `details/<shardKey(id)>.json`, so an item opens at any date without any event
 * chunk. The app does not validate with ajv (the CSP forbids its compile, design 3.3); it checks the
 * envelope and the fields the panel reads, and anything else counts as a failed load, never as an
 * unknown ID. All 256 shards exist, so a 404 is a failed load too. The names of person and entity
 * records are checked where they are read (`panels/event/names.ts`): a bad one there is "name not
 * available", and the rest of its shard still loads.
 */

/** The shard is missing, is not JSON, or does not have the shape the panel reads. */
export class DetailFormatError extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const isLangMap = (v: unknown): boolean => isObject(v) && Object.values(v).every((t) => typeof t === 'string');
const isStrings = (v: unknown): boolean => Array.isArray(v) && v.every((s) => typeof s === 'string');

/** `relatedEvents` as the panel reads it: each entry an ID and at least one chunk key (#57 PR 2). */
const readableRelated = (v: unknown): boolean =>
  Array.isArray(v) && v.every((r) => isObject(r) && typeof r.id === 'string' && isStrings(r.chunks) && (r.chunks as unknown[]).length > 0);

/**
 * `spatialEvents` as the polity panel reads it (#125): absent, or each entry an ID, at least one chunk key and
 * at least one `years` range of two finite numbers.
 */
const readableSpatial = (v: unknown): boolean =>
  v === undefined ||
  (readableRelated(v) &&
    (v as unknown[]).every((r) => {
      const years = (r as Record<string, unknown>).years;
      return Array.isArray(years) && years.length > 0 && years.every((y) => isObject(y) && isNumber(y.start) && isNumber(y.end));
    }));

/** A point with two finite coordinates, or another geometry with a string `type` (an `Area`). */
function readableGeometry(g: unknown): boolean {
  if (!isObject(g) || typeof g.type !== 'string') return false;
  if (g.type !== 'Point') return true;
  return Array.isArray(g.coordinates) && g.coordinates.length === 2 && g.coordinates.every(isNumber);
}

/** The fields of an event record the panel reads; true when they have the shape it expects. */
function readableEvent(r: Record<string, unknown>): boolean {
  const interval = r.interval;
  return (
    isLangMap(r.title) &&
    (r.description === undefined || isLangMap(r.description)) &&
    isObject(interval) && isNumber(interval.start) && (interval.end === undefined || isNumber(interval.end)) &&
    isNumber(r.precisionYears) && r.precisionYears > 0 &&
    (r.uncertainty === undefined || isNumber(r.uncertainty)) &&
    (r.calendarNote === undefined || typeof r.calendarNote === 'string') &&
    readableGeometry(r.geometry) &&
    (r.placeId === undefined || typeof r.placeId === 'string') && isStrings(r.personIds) && isStrings(r.entityIds) &&
    typeof r.domain === 'string' && typeof r.region === 'string' && typeof r.verification === 'string' &&
    Array.isArray(r.sources) &&
    r.sources.every((s) => isObject(s) && typeof s.sourceId === 'string' && (s.locator === undefined || typeof s.locator === 'string'))
  );
}

/** The fields of a place the place view reads (#58): its names, its point and its type. */
const readablePlace = (r: Record<string, unknown>): boolean =>
  isLangMap(r.names) && isObject(r.point) && r.point.type === 'Point' && readableGeometry(r.point) && typeof r.placeType === 'string';

/** Throws `DetailFormatError` unless `doc` is a `DetailShard` envelope whose records the panel can read. */
export function checkShard(doc: unknown, key: string): DetailShard[] {
  if (!isObject(doc) || doc.kind !== 'DetailShard' || doc.schemaVersion !== 1 || !Array.isArray(doc.records)) {
    throw new DetailFormatError(`details/${key}.json is not a DetailShard envelope`);
  }
  doc.records.forEach((d: unknown, i) => {
    const ok =
      isObject(d) && typeof d.id === 'string' && DETAIL_KINDS.includes(d.kind as DetailShard['kind']) &&
      isObject(d.record) && d.record.id === d.id &&
      Array.isArray(d.relationships) && readableRelated(d.relatedEvents) && readableSpatial(d.spatialEvents) &&
      (d.kind !== 'event' || readableEvent(d.record)) &&
      (d.kind !== 'place' || readablePlace(d.record));
    if (!ok) throw new DetailFormatError(`details/${key}.json: record ${i} does not have the shape the panel reads`);
  });
  return doc.records as DetailShard[];
}

export interface DetailLoader {
  /**
   * The detail of `id`, or null when its shard holds no record for it (an unknown ID). Rejects on a
   * failed load. `reload` fetches the shard again past the HTTP cache, as Retry does.
   */
  getDetail(id: string, options?: { reload?: boolean }): Promise<DetailShard | null>;
}

/**
 * A loader over `fetchJson`. Shards are cached per key, so one fetch serves every ID in it; a failed load
 * leaves no entry, so the next call fetches again.
 */
export function createDetailLoader(fetchJson: FetchJson): DetailLoader {
  const shards = new Map<string, Promise<DetailShard[]>>();
  const shard = (key: string, reload: boolean): Promise<DetailShard[]> => {
    let loading = reload ? undefined : shards.get(key);
    if (!loading) {
      loading = fetchJson(`details/${key}.json`, new AbortController().signal, { reload }).then((doc) => checkShard(doc, key));
      shards.set(key, loading);
      loading.catch(() => {
        if (shards.get(key) === loading) shards.delete(key);
      });
    }
    return loading;
  };
  return {
    async getDetail(id, options) {
      const records = await shard(shardKey(id), options?.reload ?? false);
      return records.find((d) => d.id === id) ?? null;
    },
  };
}

/** The app's loader, over `/data/`. */
export const details: DetailLoader = createDetailLoader(fetchJsonFrom(DATA_ROOT));
