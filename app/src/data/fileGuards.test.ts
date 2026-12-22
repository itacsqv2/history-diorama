import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json' with { type: 'json' };
import { parseEpochs } from '../cosmos/epochs';
import { parseFossils } from '../map/fossils';
import { parsePaleoIndex } from '../map/paleo';
import { parseDress, type DressEra } from '../panels/dress/shard';

/**
 * The app's hand-written guards against the deep-time file fixtures (#252). The schema validators run in the pipeline
 * and in `packages/schema`; the app cannot import them (the CSP forbids ajv's runtime compile, design 3.11), so its guards
 * must agree with the same fixtures: they accept every valid file, and reject every invalid one marked `appGuard: "rejects"`.
 * A guard checks the shape the app needs, so it may accept a document that only breaks a strict rule (an unknown key,
 * a slice out of order); those fixtures carry no mark.
 */
const files = import.meta.glob<string>('../../../packages/schema/fixtures/files/*/*.json', { eager: true, query: '?raw', import: 'default' });
const PREFIX = '../../../packages/schema/fixtures/files/';
type Case = { name: string; document: unknown; appGuard?: string };
const read = (...parts: string[]) => JSON.parse(files[PREFIX + parts.join('/')]!) as Case;
const has = (key: string) => Object.hasOwn(en, key);
const guards: Record<string, (doc: unknown) => unknown> = {
  PaleoIndex: (doc) => parsePaleoIndex(doc),
  CosmosEpochs: (doc) => parseEpochs(doc, has),
  FossilOccurrences: (doc) => parseFossils(doc),
  DressShard: (doc) => {
    const d = doc as { region: Parameters<typeof parseDress>[1]; era: DressEra };
    return parseDress(doc, d.region, d.era);
  },
};
const invalid = Object.keys(files).filter((p) => p.startsWith(`${PREFIX}invalid/`)).map((p) => p.slice(`${PREFIX}invalid/`.length));
const guarded = invalid.filter((f) => read('invalid', f).name in guards);

describe('the app guards read the deep-time file fixtures', () => {
  it.each(Object.keys(guards))('the valid %s fixture parses', (name) => {
    expect(guards[name]!(read('valid', `${name}.json`).document)).not.toBeNull();
  });

  it('the cosmos fixture keeps its present row out of the list and its picture with its row', () => {
    const epochs = parseEpochs(read('valid', 'CosmosEpochs.json').document, has)!;
    expect(epochs.rows.map((r) => r.id)).toEqual(['cosmos:big-bang', 'cosmos:reionisation']);
    expect(epochs.images.map((i) => i.rowId)).toEqual(['cosmos:reionisation']);
  });

  it.each(guarded)('invalid/%s is rejected when marked appGuard "rejects", else only parsed without a crash', (f) => {
    const c = read('invalid', f);
    const parsed = guards[c.name]!(c.document);
    if (c.appGuard === 'rejects') expect(parsed).toBeNull();
  });

  it('marks at least one rejected case per guarded file', () => {
    for (const name of Object.keys(guards)) {
      expect(guarded.some((f) => read('invalid', f).name === name && read('invalid', f).appGuard === 'rejects'), name).toBe(true);
    }
  });
});
