import { findDuplicateIds } from './ids';
import { REGION_GRID, REGIONS } from './schemas';
import { hasForbiddenChars } from './text';

/**
 * Error kinds. The Python validator (`pipeline/schema/validate.py`) reports the same kinds for the same
 * input; the shared fixtures in `packages/schema/fixtures/invalid` prove it.
 */
export type ErrorKind =
  | 'schema' | 'interval-order' | 'coordinate-range' | 'url-not-https'
  | 'licence-missing' | 'forbidden-character' | 'duplicate-id' | 'detail-id-mismatch'
  | 'redirect-self' | 'redirect-chain' | 'region-grid';
export type ValidationError = { kind: ErrorKind; path: string; message: string };

/** Fields that hold a link a reader may follow (design 3.11). */
const URL_KEYS = new Set(['url', 'sourcePage', 'basis', 'licenseUrl', 'page']);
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
    // A detail is found by its ID, so the record it holds must carry the same one (design 3.5).
    if (kind === 'DetailShard' && isObject(r) && isObject(r.record) && typeof r.id === 'string'
      && typeof r.record.id === 'string' && r.record.id !== r.id) {
      add('detail-id-mismatch', `${path}/record/id`, `${r.record.id} is not the detail ID ${r.id}`);
    }
  });
  const withIds = records.map((r) => (isObject(r) ? r : {}));
  for (const d of findDuplicateIds(withIds)) add('duplicate-id', `/records/${d.second}/id`, `${d.id} also at /records/${d.first}`);
  if (kind === 'Redirect') errors.push(...checkRedirects(records));
  if (kind === 'RegionGrid') errors.push(...checkRegionGrid(records));
  if (kind === 'SearchEntry') errors.push(...checkSearchEntries(records));
  return errors;
}

/**
 * A search entry's rules (#150): `f < t` (`interval-order`) and `x` inside ±180, ±90 (`coordinate-range`).
 * Non-finite numbers are reported by the walk in `checkRecords`.
 */
function checkSearchEntries(records: readonly unknown[]): ValidationError[] {
  const errors: ValidationError[] = [];
  const finite = (v: unknown): v is number => isNumber(v) && Number.isFinite(v);
  records.forEach((r, i) => {
    if (!isObject(r)) return;
    const { f, t, x } = r;
    if (finite(f) && finite(t) && !(f < t)) {
      errors.push({ kind: 'interval-order', path: `/records/${i}`, message: `f ${f} is not before t ${t}` });
    }
    if (Array.isArray(x) && finite(x[0]) && finite(x[1]) && (x[0] < -180 || x[0] > 180 || x[1] < -90 || x[1] > 90)) {
      errors.push({ kind: 'coordinate-range', path: `/records/${i}/x`, message: `[${x[0]}, ${x[1]}] is outside ±180, ±90` });
    }
  });
  return errors;
}

/**
 * The macro-region grid's rules (#148), all `region-grid`: exactly one record, and in each row of `runs`
 * an even length, region indices below `REGIONS.length`, counts of at least 1, neighbouring runs with
 * different indices, and counts summing to `REGION_GRID.columns`. Rows that are not arrays of integers
 * are left to the schema.
 */
function checkRegionGrid(records: readonly unknown[]): ValidationError[] {
  const errors: ValidationError[] = [];
  const add = (path: string, message: string) => errors.push({ kind: 'region-grid', path, message });
  if (records.length !== 1) add('/records', `a region grid holds exactly one record, not ${records.length}`);
  records.forEach((r, i) => {
    if (!isObject(r) || !Array.isArray(r.runs)) return;
    r.runs.forEach((row: unknown, j) => {
      const path = `/records/${i}/runs/${j}`;
      if (!Array.isArray(row) || !row.every((v) => Number.isInteger(v))) return;
      const runs = row as number[];
      if (runs.length % 2 !== 0) {
        add(path, `${runs.length} values is not a list of [regionIndex, count] pairs`);
        return;
      }
      let sum = 0;
      for (let k = 0; k < runs.length; k += 2) {
        if (runs[k] >= REGIONS.length) add(`${path}/${k}`, `region index ${runs[k]} is not below ${REGIONS.length}`);
        if (runs[k + 1] < 1) add(`${path}/${k + 1}`, `run count ${runs[k + 1]} is below 1`);
        if (k > 0 && runs[k] === runs[k - 2]) add(`${path}/${k}`, `region index ${runs[k]} repeats the run before it`);
        sum += runs[k + 1];
      }
      if (sum !== REGION_GRID.columns) add(path, `the counts sum to ${sum}, not ${REGION_GRID.columns}`);
    });
  });
  return errors;
}

/**
 * The redirect map's rules (design 3.3, AC-21): each source once (`duplicate-id`), no ID redirecting to
 * itself (`redirect-self`), and no target that is also a source (`redirect-chain`), so one lookup resolves.
 */
function checkRedirects(records: readonly unknown[]): ValidationError[] {
  const errors: ValidationError[] = [];
  const pairs = records.map((r) => (isObject(r) && typeof r.from === 'string' && typeof r.to === 'string' ? { from: r.from, to: r.to } : null));
  const sources = new Map<string, number>();
  pairs.forEach((p, i) => {
    if (!p) return;
    const first = sources.get(p.from);
    if (first === undefined) sources.set(p.from, i);
    else errors.push({ kind: 'duplicate-id', path: `/records/${i}/from`, message: `${p.from} also at /records/${first}` });
  });
  pairs.forEach((p, i) => {
    if (!p) return;
    if (p.from === p.to) errors.push({ kind: 'redirect-self', path: `/records/${i}/to`, message: `${p.to} redirects to itself` });
    else if (sources.has(p.to)) {
      errors.push({ kind: 'redirect-chain', path: `/records/${i}/to`, message: `${p.to} is also a source, at /records/${sources.get(p.to)}` });
    }
  });
  return errors;
}

/**
 * Checks on one place tile's properties that the schema cannot express (decision B4): forbidden
 * characters in text, and `f < t`. A non-finite `f` or `t` is an `interval-order` error, as in records.
 */
export function checkPlaceTileProperties(props: unknown): ValidationError[] {
  if (!isObject(props)) return [];
  const errors: ValidationError[] = [];
  for (const [k, v] of Object.entries(props)) {
    if (typeof v === 'string' && hasForbiddenChars(v)) {
      errors.push({ kind: 'forbidden-character', path: `/${k}`, message: 'control or bidirectional override character' });
    }
    if ((k === 'f' || k === 't') && isNumber(v) && !Number.isFinite(v)) {
      errors.push({ kind: 'interval-order', path: `/${k}`, message: `${v} is not a finite number` });
    }
  }
  const { f, t } = props;
  if (isNumber(f) && Number.isFinite(f) && isNumber(t) && Number.isFinite(t) && !(f < t)) {
    errors.push({ kind: 'interval-order', path: '', message: `f ${f} is not before t ${t}` });
  }
  return errors;
}
