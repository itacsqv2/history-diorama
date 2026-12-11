import { useEffect, useState } from 'react';
import type { DetailShard } from '@diorama/schema';
import { details, type DetailLoader } from '../../data/details';

/** A language map, as `SourceText` takes it. Declared here so the real-data test (no JSX) can import this file. */
type LangMap = Readonly<Record<string, string>>;

/**
 * The names an event panel shows for other records (#57, design 2 "Selecting"): its place, its people
 * (`personIds`) and its polities (`entityIds`). Each name comes from that record's own detail shard,
 * through the shared detail loader, so one shard fetch serves every ID in it and the selected event's
 * own shard is never fetched twice.
 *
 * A name that cannot be shown is "name not available", never an ID and never a failed panel: its shard
 * failed to load, its shard has no record for it (12 relation-only polity IDs have none, #58), or its
 * record has no usable `names`. The rest of the panel stays.
 */

/** The most people, and the most polities, the panel names. A longer list ends with "and N more". */
export const NAME_LIMIT = 12;

/** The names of one record, or null when they are not available. */
export type Named = { id: string; names: LangMap | null };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The names of a place, person or entity detail, or null. The detail loader checks only the shard's
 * envelope for these kinds, so the names are checked here: a language map of non-empty strings.
 */
export function namesOf(detail: DetailShard | null): LangMap | null {
  if (!detail || (detail.kind !== 'place' && detail.kind !== 'person' && detail.kind !== 'entity')) return null;
  const names: unknown = (detail.record as { names?: unknown }).names;
  if (!isObject(names)) return null;
  const entries = Object.entries(names);
  if (entries.length === 0 || !entries.every(([, t]) => typeof t === 'string' && t !== '')) return null;
  return names as LangMap;
}

/** The first `NAME_LIMIT` IDs, and how many more the list holds. */
export function limited(ids: readonly string[]): { shown: string[]; more: number } {
  return { shown: ids.slice(0, NAME_LIMIT), more: Math.max(0, ids.length - NAME_LIMIT) };
}

/** The names of `id`. Never rejects: anything that keeps the name from showing gives null. */
export async function loadName(id: string, loader: DetailLoader = details): Promise<Named> {
  try {
    return { id, names: namesOf(await loader.getDetail(id)) };
  } catch (error) {
    console.warn(`DIORAMA: the name of ${id} could not be loaded`, error);
    return { id, names: null };
  }
}

/** The names of `ids`, in order. Never rejects. */
export function loadNames(ids: readonly string[], loader: DetailLoader = details): Promise<Named[]> {
  return Promise.all(ids.map((id) => loadName(id, loader)));
}

/**
 * The value of an answer when it belongs to `key`, else undefined: an answer for an older key (a newer
 * selection, or a Retry, came since) is never shown. Keys compare with `===`.
 */
export function answerFor<K, V>(answer: { key: K; value: V } | null, key: K): V | undefined {
  return answer !== null && answer.key === key ? answer.value : undefined;
}

/**
 * The names of `ids` for a panel: null while they load. A new list drops the answer for the old one.
 * `ids` is compared by value, so a new array with the same IDs loads nothing.
 */
export function useNames(ids: readonly string[], loader: DetailLoader = details): Named[] | null {
  const key = ids.join('\n');
  const [state, setState] = useState<{ key: string; value: Named[] } | null>(null);
  useEffect(() => {
    if (key === '') return;
    let live = true;
    void loadNames(key.split('\n'), loader).then((names) => {
      if (live) setState({ key, value: names });
    });
    return () => {
      live = false;
    };
  }, [key, loader]);
  if (key === '') return [];
  return answerFor(state, key) ?? null;
}
