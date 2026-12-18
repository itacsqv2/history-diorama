import { EnvelopeSchema, FILE_SCHEMAS, PlaceTilePropertiesSchema, RECORD_SCHEMAS } from './schemas.ts';

/** File name to content for every JSON copy in `packages/schema/json/`. Used by `npm run schema:emit` and its staleness test. */
export function emitSchemas(): Record<string, string> {
  const all = { Envelope: EnvelopeSchema, ...RECORD_SCHEMAS, ...FILE_SCHEMAS, PlaceTileProperties: PlaceTilePropertiesSchema };
  return Object.fromEntries(Object.entries(all).map(([name, s]) => [`${name}.schema.json`, `${JSON.stringify(s, null, 2)}\n`]));
}
