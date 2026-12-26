import { hashValue, numberValue } from './hash';

/**
 * The map's part of the URL hash (design 3.8): `c` (centre), `z` (zoom), `p` (projection) and `sel`
 * (the selected polity, event or place). The timeline's `t` and `s` are in `timeline/url.ts`, and `lang` in `lang.ts`.
 * Each key is read on its own: an invalid value falls back to its default and leaves the others alone.
 */

export type Projection = 'globe' | 'flat';
export const PROJECTIONS: readonly Projection[] = ['globe', 'flat'];
export const DEFAULT_PROJECTION: Projection = 'globe';

/**
 * The projection after the hash changes from `oldHash` to `hash` (on load, `oldHash` is empty and
 * `current` the default), and whether `p` must be written with it:
 * - a valid `p` is followed;
 * - an invalid `p` gives the default, written back so the link says what the page shows;
 * - a removed `p` keeps the projection on screen, written back only when the old hash had `p`. A hash
 *   that never had `p` stays without it.
 */
export function projectionEdit(oldHash: string, hash: string, current: Projection): { projection: Projection; write: boolean } {
  const p = hashValue(hash, 'p');
  if (p !== null && PROJECTIONS.includes(p as Projection)) return { projection: p as Projection, write: false };
  if (p !== null) return { projection: DEFAULT_PROJECTION, write: true };
  return { projection: current, write: hashValue(oldHash, 'p') !== null };
}

/** MapLibre's zoom range (`minZoom` 0, `maxZoom` 22). */
export const MAX_ZOOM = 22;

export interface Camera {
  /** Longitude and latitude in degrees. */
  center: [number, number];
  zoom: number;
}

/** The map view a link asks for. A null centre or zoom means the default: the world view on this screen. */
export interface MapHashView {
  center: [number, number] | null;
  zoom: number | null;
  projection: Projection;
}

const COORD = /^-?\d+(\.\d+)?$/;

function centerFromHash(hash: string): [number, number] | null {
  const parts = hashValue(hash, 'c')?.split(',');
  if (parts?.length !== 2 || !parts.every((p) => COORD.test(p))) return null;
  const [lng, lat] = parts.map(Number);
  return Math.abs(lng) <= 180 && Math.abs(lat) <= 90 ? [lng, lat] : null;
}

export function mapFromHash(hash: string): MapHashView {
  const zoom = numberValue(hash, 'z');
  const p = hashValue(hash, 'p');
  return {
    center: centerFromHash(hash),
    zoom: zoom !== null && zoom >= 0 && zoom <= MAX_ZOOM ? zoom : null,
    projection: PROJECTIONS.includes(p as Projection) ? (p as Projection) : DEFAULT_PROJECTION,
  };
}

/** Rounds to `digits` decimals, as plain text without trailing zeros or exponent notation. */
function fixed(value: number, digits: number): string {
  const text = String(Number(value.toFixed(digits)));
  return text === '-0' ? '0' : text;
}

/**
 * `c` to 5 decimals (about a metre) and `z` to 3 (a 0.07% change of scale), so a shared link opens
 * on the same view to the pixel at any zoom the map allows.
 */
export function encodeCamera({ center, zoom }: Camera): { c: string; z: string } {
  return { c: `${fixed(center[0], 5)},${fixed(center[1], 5)}`, z: fixed(zoom, 3) };
}

/**
 * Where a hand-edited hash moves the camera, or null to stay. A key is followed only when it is valid
 * and its text differs from the current camera's own encoding: an edit of `t` alone keeps the map
 * exactly where it is, not moved by the rounding of `c` and `z` (AC-2, INV-1).
 */
export function cameraEdit(hash: string, current: Camera): Partial<Camera> | null {
  const { center, zoom } = mapFromHash(hash);
  const now = encodeCamera(current);
  const move: Partial<Camera> = {};
  if (center && hashValue(hash, 'c') !== now.c) move.center = center;
  if (zoom !== null && hashValue(hash, 'z') !== now.z) move.zoom = zoom;
  return move.center || move.zoom !== undefined ? move : null;
}

/**
 * The selection in a link (design 3.8). A polity is its entity, whether it is an aggregate row (design
 * 3.6, "Selection"), and the year it was selected at: the entity and the year name the polity without a
 * geometry ID, so the link survives a data rebuild (design 3.3). An event or a place is its record ID
 * alone (#57); its detail shard says which of the two it is.
 */
export type SelKey = { kind: 'polity'; e: string; agg: boolean; year: number } | { kind: 'item'; id: string };

/** Polity years have at most 4 digits; 11 allows any year on the timeline, and no more. */
const YEAR = /^-?\d{1,11}$/;
/** Real entity IDs are far shorter; a longer value is not one (review minor 5). */
export const MAX_ENTITY_LENGTH = 200;
/**
 * The shape of a record ID: a source key, `:`, and a local part. The exact rule (`isId` in
 * `@diorama/schema`) runs in the map chunk when a polity is resolved, and in the event chunk when an
 * item is: that package would add about 2 KB to the initial JS (design 3.9).
 */
const ENTITY = /^[a-z][a-z0-9-]*:[A-Za-z0-9._~%#-]+$/;
/** The source key and its colon, percent-encoded by another tool: nothing but the separator can be the first `%3A` of an ID. */
const ENCODED_COLON = /^([a-z][a-z0-9-]*)%3a/i;
/** A Wikidata item or property event, `wd:Q…` or `wd:Q…#P…`: the only IDs that may hold `#`. */
const WD_ITEM = /^wd:Q[1-9]\d*(#P[1-9]\d*)?$/;

/**
 * `sel=<id>` for an event or a place: every `#` of a `wd:` ID is written `%23`, so the value cannot end
 * the URL's own fragment syntax for other tools. `wd:` IDs never hold `%`, so `%23` in one is always a
 * `#`; any other ID keeps its text as written, because its local part is percent-encoded and its `%XX`
 * belong to the ID. A literal `#` in a `wd:` ID is read too and written back as `%23`.
 */
function itemFromHash(value: string): SelKey | null {
  if (value.length > MAX_ENTITY_LENGTH) return null;
  if (value.startsWith('wd:')) {
    const id = value.replaceAll('%23', '#');
    return WD_ITEM.test(id) ? { kind: 'item', id } : null;
  }
  return ENTITY.test(value) && !value.includes('#') ? { kind: 'item', id: value } : null;
}

/**
 * A polity is `sel=<entity>,<year>`, and an aggregate `sel=<entity>,<year>,agg`. Entity IDs never
 * contain `,`, `&` or `=` (`ID_PATTERN`), so the value needs no escaping. A value with one part is an
 * event or a place (`itemFromHash`). The colon after the source may be written `%3A` (#370). Null when
 * the key is missing or malformed.
 */
export function selFromHash(hash: string): SelKey | null {
  const value = hashValue(hash, 'sel')?.replace(ENCODED_COLON, '$1:');
  if (value === undefined) return null;
  const parts = value.split(',');
  if (parts.length === 1) return itemFromHash(value);
  if (parts.length > 3) return null;
  const [e, year, flag] = parts;
  if (e.length > MAX_ENTITY_LENGTH || !ENTITY.test(e) || !YEAR.test(year) || (flag !== undefined && flag !== 'agg')) return null;
  return { kind: 'polity', e, agg: flag === 'agg', year: Number(year) };
}

export function encodeSel(sel: SelKey | null): { sel: string | null } {
  if (!sel) return { sel: null };
  if (sel.kind === 'item') return { sel: sel.id.replaceAll('#', '%23') };
  return { sel: `${sel.e},${Math.floor(sel.year)}${sel.agg ? ',agg' : ''}` };
}
