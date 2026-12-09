import { findDuplicateIds } from './ids';
import { hasForbiddenChars } from './text';

/**
 * Error kinds. The Python validator (`pipeline/schema/validate.py`) reports the same kinds for the same
 * input; the shared fixtures in `packages/schema/fixtures/invalid` prove it.
 */
export type ErrorKind =
  | 'schema' | 'interval-order' | 'coordinate-range' | 'url-not-https'
  | 'licence-missing' | 'forbidden-character' | 'duplicate-id';
export type ValidationError = { kind: ErrorKind; path: string; message: string };

/** Fields that hold a link a reader may follow (design 3.11). */
const URL_KEYS = new Set(['url', 'sourcePage']);
/** `https://` and a host. Python uses the same pattern with `\Z` for `$`. */
const HTTPS_URL = /^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]+)?([/?#]|$)/u;
/** Kinds whose records carry their own licence. */
const LICENSED_KINDS = new Set(['Source', 'MediaAsset', 'TemporalGeometry']);
/** Blank means only these characters, in both languages: `trim()` and `str.strip()` disagree on others. */
const BLANK = /^[ \t\n\r]*$/u;

const isNumber = (v: unknown): v is number => typeof v === 'number';
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The error kind for a non-finite number at `path`: the kind of the field, else `schema`. */
const nonFiniteKind = (path: string): ErrorKind =>
  /\/(start|end)$/u.test(path) ? 'interval-order' : /\/coordinates\/[0-9]+$/u.test(path) ? 'coordinate-range' : 'schema';

/** Checks a JSON Schema cannot express. Runs on every record, whether or not it passed the schema. */
export function checkRecords(kind: string, records: readonly unknown[]): ValidationError[] {
  const errors: ValidationError[] = [];
  const add = (kind: ErrorKind, path: string, message: string) => errors.push({ kind, path, message });

  const walk = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
      if (hasForbiddenChars(value)) add('forbidden-character', path, 'control or bidirectional override character');
      return;
    }
    if (isNumber(value)) {
      if (!Number.isFinite(value)) add(nonFiniteKind(path), path, `${value} is not a finite number`);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, `${path}/${i}`));
      return;
    }
    if (!isObject(value)) return;
    // An interval: a missing end is +∞ (design 3.3). Non-finite bounds are reported where they sit.
    const { start, end } = value;
    if (isNumber(start) && Number.isFinite(start) && isNumber(end) && Number.isFinite(end) && !(start < end)) {
      add('interval-order', path, `start ${start} is not before end ${end}`);
    }
    const c = value.coordinates;
    if (value.type === 'Point' && Array.isArray(c) && isNumber(c[0]) && isNumber(c[1]) && Number.isFinite(c[0]) && Number.isFinite(c[1])) {
      if (c[0] < -180 || c[0] > 180 || c[1] < -90 || c[1] > 90) add('coordinate-range', `${path}/coordinates`, `[${c[0]}, ${c[1]}] is outside ±180, ±90`);
    }
    for (const [k, v] of Object.entries(value)) {
      if (URL_KEYS.has(k) && typeof v === 'string' && !HTTPS_URL.test(v)) add('url-not-https', `${path}/${k}`, 'URL must be https:// with a host');
      walk(v, `${path}/${k}`);
    }
  };

  records.forEach((r, i) => {
    const path = `/records/${i}`;
    walk(r, path);
    if (LICENSED_KINDS.has(kind) && isObject(r) && (typeof r.license !== 'string' || BLANK.test(r.license))) {
      add('licence-missing', `${path}/license`, 'licence is missing or blank');
    }
  });
  const withIds = records.map((r) => (isObject(r) ? r : {}));
  for (const d of findDuplicateIds(withIds)) add('duplicate-id', `/records/${d.second}/id`, `${d.id} also at /records/${d.first}`);
  return errors;
}
