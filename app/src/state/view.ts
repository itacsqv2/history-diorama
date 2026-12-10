import { hashValue, numberValue } from './hash';

/**
 * The map's part of the URL hash (design 3.8): `c` (centre), `z` (zoom), `p` (projection) and `sel`
 * (the selected polity). The timeline's `t` and `s` are in `timeline/url.ts`, and `lang` in `lang.ts`.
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
 * The selected polity in a link: its entity, whether it is an aggregate row (design 3.6, "Selection"),
 * and the year it was selected at. The entity and the year name the polity without a geometry ID, so
 * the link survives a data rebuild (design 3.3).
 */
export interface SelKey {
  e: string;
  agg: boolean;
  year: number;
}

/** Polity years have at most 4 digits; 11 allows any year on the timeline, and no more. */
const YEAR = /^-?\d{1,11}$/;
/** Real entity IDs are far shorter; a longer value is not one (review minor 5). */
export const MAX_ENTITY_LENGTH = 200;
/**
 * The shape of a record ID: a source key, `:`, and a local part. The exact rule (`isId` in
 * `@diorama/schema`) runs in the map chunk when the selection is resolved: that package would add
 * about 2 KB to the initial JS (design 3.9).
 */
const ENTITY = /^[a-z][a-z0-9-]*:[A-Za-z0-9._~%#-]+$/;

/**
 * `sel=<entity>,<year>` for a polity, and `sel=<entity>,<year>,agg` for an aggregate. Entity IDs
 * never contain `,`, `&` or `=` (`ID_PATTERN`), so the value needs no escaping. Null when the key is
 * missing or malformed.
 */
export function selFromHash(hash: string): SelKey | null {
  const parts = hashValue(hash, 'sel')?.split(',');
  if (!parts || parts.length < 2 || parts.length > 3) return null;
  const [e, year, flag] = parts;
  if (e.length > MAX_ENTITY_LENGTH || !ENTITY.test(e) || !YEAR.test(year) || (flag !== undefined && flag !== 'agg')) return null;
  return { e, agg: flag === 'agg', year: Number(year) };
}

export function encodeSel(sel: SelKey | null): { sel: string | null } {
  if (!sel) return { sel: null };
  return { sel: `${sel.e},${Math.floor(sel.year)}${sel.agg ? ',agg' : ''}` };
}
