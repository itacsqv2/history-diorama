/**
 * Test only: the stand-in event chunks in `app/e2e/fixtures/events/`, keyed by their path under the data
 * root (`events/index.json`, `events/1500-1550.json`, ...). `python -m pipeline.standins` writes them
 * from the committed Wikidata fixtures; the README there says how. No app module imports this file.
 */
const files = import.meta.glob<unknown>('../../e2e/fixtures/events/*.json', { eager: true, import: 'default' });

export const STANDINS: Readonly<Record<string, unknown>> = Object.fromEntries(
  Object.entries(files).map(([path, doc]) => [`events/${path.slice(path.lastIndexOf('/') + 1)}`, doc]),
);

/** A deep copy of a stand-in file, so a test can change it without touching the others. */
export function standin(path: string): unknown {
  if (!(path in STANDINS)) throw new Error(`no stand-in ${path}`);
  return structuredClone(STANDINS[path]);
}
