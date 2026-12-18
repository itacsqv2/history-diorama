/**
 * Validator entry, `@diorama/schema/validate`. Pipeline and tests only: ajv compiles code with
 * `new Function`, which the app's CSP forbids (design 3.11), so the app never imports this file.
 * `strictRequired` is off because `TemporalGeometry` requires `statusSource` inside an `if`/`then`.
 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import { checkFile, checkPlaceTileProperties, checkRecords, type ValidationError } from './checks';
import { EnvelopeSchema, FILE_SCHEMAS, PlaceTilePropertiesSchema, RECORD_SCHEMAS, type FileName, type Kind } from './schemas';

export type { ErrorKind, ValidationError } from './checks';

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
const envelope = ajv.compile(EnvelopeSchema);
const byKind = Object.fromEntries(
  Object.entries(RECORD_SCHEMAS).map(([k, s]) => [k, ajv.compile(s)]),
) as Record<Kind, ReturnType<typeof ajv.compile>>;
const placeTile = ajv.compile(PlaceTilePropertiesSchema);
const byFile = Object.fromEntries(
  Object.entries(FILE_SCHEMAS).map(([k, sc]) => [k, ajv.compile(sc)]),
) as Record<FileName, ReturnType<typeof ajv.compile>>;

/** Validates one published file: the envelope, every record against its kind's schema, then the code checks. */
export function validateDocument(doc: unknown): ValidationError[] {
  if (!envelope(doc)) {
    return (envelope.errors ?? []).map((e) => ({ kind: 'schema', path: e.instancePath, message: e.message ?? '' }));
  }
  const { kind, records } = doc as { kind: Kind; records: unknown[] };
  const check = byKind[kind];
  const errors: ValidationError[] = [];
  records.forEach((r, i) => {
    if (!check(r)) {
      for (const e of check.errors ?? []) errors.push({ kind: 'schema', path: `/records/${i}${e.instancePath}`, message: e.message ?? '' });
    }
  });
  return [...errors, ...checkRecords(kind, records)];
}

/** Validates the properties of one feature of the places archive (decision B4): the schema, then the code checks. */
export function validatePlaceTileProperties(props: unknown): ValidationError[] {
  const errors: ValidationError[] = placeTile(props)
    ? []
    : (placeTile.errors ?? []).map((e) => ({ kind: 'schema', path: e.instancePath, message: e.message ?? '' }));
  return [...errors, ...checkPlaceTileProperties(props)];
}

/** Validates one deep-time file (#252): the schema named `name`, then the code checks of `checkFile`. */
export function validateFile(name: FileName, doc: unknown): ValidationError[] {
  const check = byFile[name];
  const errors: ValidationError[] = check(doc)
    ? []
    : (check.errors ?? []).map((e) => ({ kind: 'schema', path: e.instancePath, message: e.message ?? '' }));
  return [...errors, ...checkFile(name, doc)];
}
