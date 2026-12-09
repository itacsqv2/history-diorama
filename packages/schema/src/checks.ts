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
/** Kinds whose records carry their own licence. */
const LICENSED_KINDS = new Set(['Source', 'MediaAsset', 'TemporalGeometry']);

const isNumber = (v: unknown): v is number => typeof v === 'number';
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks a JSON Schema cannot express. Runs on every record, whether or not it passed the schema. */
export function checkRecords(kind: string, records: readonly unknown[]): ValidationError[] {
  const errors: ValidationError[] = [];
  const add = (kind: ErrorKind, path: string, message: string) => errors.push({ kind, path, message });

  const walk = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
      if (hasForbiddenChars(value)) add('forbidden-character', path, 'control or bidirectional override character');
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, `${path}/${i}`));
      return;
    }
    if (!isObject(value)) return;
    if (isNumber(value.start) && isNumber(value.end) && !(value.start < value.end)) {
      add('interval-order', path, `start ${value.start} is not before end ${value.end}`);
    }
    const c = value.coordinates;
    if (value.type === 'Point' && Array.isArray(c) && isNumber(c[0]) && isNumber(c[1])) {
      if (c[0] < -180 || c[0] > 180 || c[1] < -90 || c[1] > 90) add('coordinate-range', `${path}/coordinates`, `[${c[0]}, ${c[1]}] is outside ±180, ±90`);
    }
    for (const [k, v] of Object.entries(value)) {
      if (URL_KEYS.has(k) && typeof v === 'string' && !v.startsWith('https://')) add('url-not-https', `${path}/${k}`, 'URL must start with https://');
      walk(v, `${path}/${k}`);
    }
  };

  records.forEach((r, i) => {
    const path = `/records/${i}`;
    walk(r, path);
    if (LICENSED_KINDS.has(kind) && isObject(r) && (typeof r.license !== 'string' || r.license.trim() === '')) {
      add('licence-missing', `${path}/license`, 'licence is missing or blank');
    }
  });
  const withIds = records.map((r) => (isObject(r) ? r : {}));
  for (const d of findDuplicateIds(withIds)) add('duplicate-id', `/records/${d.second}/id`, `${d.id} also at /records/${d.first}`);
  return errors;
}
