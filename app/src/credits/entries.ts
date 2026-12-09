import inventoryJson from './inventory.json';

/**
 * The credits view model (issue #14, design 3.4, AC-15).
 *
 * Datasets come from `sources.json`, which the pipeline writes from `data/sources.lock.json`, so they
 * never go out of date. `inventory.json` adds licence links and the fonts. Planned entries stay in the
 * inventory and are not shown: the view lists only what the build ships.
 */
export const SOURCES_URL = '/data/sources.json';

/**
 * A `Source` record as the view reads it. `citation` is optional and not in the shared schema yet
 * (#29 adds it); the view shows it when present, so it needs no change when #29 lands.
 */
export interface SourceRecord {
  id: string;
  title: string;
  url: string;
  license: string;
  attribution: string;
  version: string;
  modified?: string;
  citation?: string;
}

export interface Licence {
  name: string;
  url: string;
}

interface Inventory {
  licences: Record<string, Licence>;
  fonts: readonly {
    id: string;
    status: string;
    title: string;
    license: string | null;
    attribution: string;
    url: string;
  }[];
}

export const INVENTORY: Inventory = inventoryJson;

export interface CreditEntry {
  id: string;
  name: string;
  version?: string;
  /** Only `https:` links are rendered (design 3.11). */
  url?: string;
  /** The SPDX ID when the inventory has no name or link for it. */
  licence: { name: string; url?: string };
  attribution: string;
  modified?: string;
  citation?: string;
}

export interface Credits {
  datasets: CreditEntry[];
  fonts: CreditEntry[];
}

/** `value` when it is an `https:` URL with a host, else undefined. */
export function safeUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname ? url.href : undefined;
  } catch {
    return undefined;
  }
}

const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const optionalText = (value: unknown): string | undefined => (text(value) ? value : undefined);

/**
 * The records of a `sources.json` document. Throws when the document is not a `Source` document
 * or a record lacks a required text field, so the view shows an error instead of partial credits.
 */
export function parseSources(doc: unknown): SourceRecord[] {
  const d = doc as { kind?: unknown; records?: unknown } | null;
  if (!d || d.kind !== 'Source' || !Array.isArray(d.records)) throw new Error('not a Source document');
  return d.records.map((r: Record<string, unknown>, i: number) => {
    for (const key of ['id', 'title', 'url', 'license', 'attribution', 'version'] as const) {
      if (!text(r?.[key])) throw new Error(`record ${i} has no ${key}`);
    }
    return {
      id: r.id as string,
      title: r.title as string,
      url: r.url as string,
      license: r.license as string,
      attribution: r.attribution as string,
      version: r.version as string,
      modified: optionalText(r.modified),
      citation: optionalText(r.citation),
    };
  });
}

function licenceOf(spdx: string | null, inventory: Inventory): CreditEntry['licence'] {
  const known = spdx ? inventory.licences[spdx] : undefined;
  return known ? { name: known.name, url: safeUrl(known.url) } : { name: spdx ?? '' };
}

/** The entries the credits view shows: every dataset in `sources.json`, then every shipped font. */
export function creditEntries(records: readonly SourceRecord[], inventory: Inventory = INVENTORY): Credits {
  return {
    datasets: records.map((r) => ({
      id: r.id,
      name: r.title,
      version: r.version,
      url: safeUrl(r.url),
      licence: licenceOf(r.license, inventory),
      attribution: r.attribution,
      modified: r.modified,
      citation: r.citation,
    })),
    fonts: inventory.fonts
      .filter((f) => f.status === 'shipped')
      .map((f) => ({
        id: f.id,
        name: f.title,
        url: safeUrl(f.url),
        licence: licenceOf(f.license, inventory),
        attribution: f.attribution,
      })),
  };
}

/** Loads and parses `sources.json`. Rejects on a network error, an HTTP error or a bad document. */
export async function loadSources(url: string = SOURCES_URL, fetchFn: typeof fetch = fetch): Promise<SourceRecord[]> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseSources(await response.json());
}
