import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * True when `app/public/data` is the full snapshot build (`npm run data`): no source in `sources.json` carries
 * the fixture-cut change code (issue #34). Same rule as `servesFullData` in `app/e2e/budget.spec.ts`.
 */
export function servesFullData(dataDir: string): boolean {
  const doc = JSON.parse(readFileSync(join(dataDir, 'sources.json'), 'utf8')) as { records: { changes?: string[] }[] };
  return doc.records.length > 0 && !doc.records.some((s) => s.changes?.includes('fixture_cut'));
}
