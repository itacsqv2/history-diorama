import type { Region } from '@diorama/schema';
import { licenceFacts } from '../Photo';

/**
 * The clothing shard of one region and era (#280, `dress/<region>-<era>.json`), read by the app's own guard: the
 * schema validators run in the pipeline and the app cannot compile a schema (the CSP forbids it, design 3.11), so this
 * checks what the section draws. An item that fails is left out; a shard with fewer than 3 good items, or one that is
 * not the file asked for, is no shard (the section shows nothing, as for a cell without a file).
 *
 * Every link and file the section uses is checked here, so a bad record shows nothing instead of a link to another
 * site: the museum page is `https:` on the museum's own host, the licence is CC0 or public domain with its own
 * page, and the images are the item's two WebP files of the shard's folder (CSP `img-src 'self'`).
 */

export const DRESS_ERAS = ['before-0', '0-1000', '1000-1500', '1500-1800', '1800-on'] as const;
export type DressEra = (typeof DRESS_ERAS)[number];
export type DressCertainty = 'artefact' | 'depiction' | 'reconstruction';

/** Cells with fewer objects than this show no section (issue #280 decision 2); the pipeline writes no file for them. */
export const MIN_ITEMS = 3;

export interface DressItem {
  readonly id: string;
  readonly title: string;
  readonly certainty: DressCertainty;
  readonly date: string;
  readonly museum: string;
  readonly maker: string | null;
  readonly licenseName: string;
  readonly licenseUrl: string;
  readonly objectUrl: string;
  readonly thumb: string;
  readonly image: string;
  readonly width: number;
  readonly height: number;
}

export interface DressShard {
  readonly region: Region;
  readonly era: DressEra;
  readonly eligible: number;
  readonly items: readonly DressItem[];
}

/** The era a year falls in; the same bounds as `pipeline/dress/eras.py`, mid-point rule included on the pipeline's side. */
export function dressEra(year: number): DressEra {
  if (year < 0) return 'before-0';
  if (year < 1000) return '0-1000';
  if (year < 1500) return '1000-1500';
  if (year < 1800) return '1500-1800';
  return '1800-on';
}

const OBJECT_URL: Record<string, RegExp> = {
  met: /^https:\/\/www\.metmuseum\.org\/art\/collection\/search\/[0-9]+$/,
  cleveland: /^https:\/\/(?:www\.)?clevelandart\.org\/art\/[A-Za-z0-9._-]+$/,
};
const ID = /^(met|cleveland):([0-9]+)$/;
const CERTAINTIES: readonly string[] = ['artefact', 'depiction', 'reconstruction'];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= 600;
const size = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 960;

function item(raw: unknown): DressItem | null {
  if (!isObject(raw) || typeof raw.id !== 'string') return null;
  const id = ID.exec(raw.id);
  const date = isObject(raw.date) ? raw.date.text : undefined;
  const facts = typeof raw.license === 'string' ? licenceFacts(raw.license) : null;
  if (
    !id || !text(raw.title) || typeof date !== 'string' || !text(raw.museum) || typeof raw.certainty !== 'string' || !CERTAINTIES.includes(raw.certainty) ||
    typeof raw.objectUrl !== 'string' || !OBJECT_URL[id[1]!]!.test(raw.objectUrl) ||
    // Only the two licences the pipeline admits, each with the page it is under.
    !facts || (raw.license !== 'CC0-1.0' && raw.license !== 'LicenseRef-PublicDomain') || raw.licenseUrl !== facts.url ||
    raw.thumb !== `img/${id[1]}-${id[2]}-240.webp` || raw.image !== `img/${id[1]}-${id[2]}-960.webp` || !size(raw.width) || !size(raw.height) ||
    (raw.maker !== undefined && !text(raw.maker))
  ) {
    return null;
  }
  return {
    id: raw.id, title: raw.title.trim(), certainty: raw.certainty as DressCertainty, date: date.trim(), museum: raw.museum.trim(),
    maker: typeof raw.maker === 'string' ? raw.maker.trim() : null, licenseName: facts.name, licenseUrl: facts.url, objectUrl: raw.objectUrl,
    thumb: raw.thumb, image: raw.image, width: raw.width, height: raw.height,
  };
}

/** The shard for `region` and `era`, or null when `doc` is not that file or has fewer than `MIN_ITEMS` good items. */
export function parseDress(doc: unknown, region: Region, era: DressEra): DressShard | null {
  if (!isObject(doc) || doc.schemaVersion !== 1 || doc.kind !== 'DressShard' || doc.region !== region || doc.era !== era || !Array.isArray(doc.items)) return null;
  const seen = new Set<string>();
  const items = doc.items.flatMap((raw) => {
    const it = item(raw);
    if (!it || seen.has(it.id)) return [];
    seen.add(it.id);
    return [it];
  });
  if (items.length < MIN_ITEMS) return null;
  const eligible = typeof doc.eligible === 'number' && Number.isInteger(doc.eligible) && doc.eligible >= items.length ? doc.eligible : items.length;
  return { region, era, eligible, items };
}

/** The size a 240 px thumbnail has: the 960 px image's shape, its longer side 240. */
export function thumbSize(width: number, height: number): { width: number; height: number } {
  const k = 240 / Math.max(width, height);
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}
