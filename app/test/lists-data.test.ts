import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESKTOP_CACHE_BYTES, type Bbox } from '@diorama/engine';
import { REGIONS } from '@diorama/schema';
import { describe, expect, it } from 'vitest';
import { EngineHost } from '../src/data/host';
import type { EventQuery, FromWorker, Reply } from '../src/data/protocol';

/**
 * #154: the worker's reply with the "here" and "meanwhile" lists stays small on the fixture build. A reply
 * carries at most 14 markers and 2 × 10 rows; the lead's cap is 16 KB for the largest reply of a sweep.
 */

// `npm run data:fixtures` (run by verify before Vitest) writes the pipeline's output here.
const DATA = join(import.meta.dirname, '..', 'public', 'data');

/** The cap on one serialised reply (lead's condition on #154). */
const REPLY_CAP_BYTES = 16 * 1024;

const WORLD: Bbox = [-180, -85, 180, 85];
const VIEWS: { bbox: Bbox; zoom: number; cap: EventQuery['cap'] }[] = [
  { bbox: WORLD, zoom: 1, cap: null },
  { bbox: WORLD, zoom: 2, cap: { lon: 10, lat: 40, radius: 90 } },
  { bbox: [-10, 35, 30, 60], zoom: 4, cap: null },
  { bbox: [8, 44, 11, 46.5], zoom: 7, cap: null },
];

/** Lets the host drain, and waits while the chunks of the focus window load. */
async function settle(last: () => Reply | undefined): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    await new Promise((r) => setTimeout(r, 0));
    const r = last();
    if (r && r.load.ready) return;
  }
}

describe('the worker reply with the lists, on the fixture build (#154)', () => {
  it(`stays under ${REPLY_CAP_BYTES} B for every view, date, window, region and language of a sweep`, async () => {
    const posts: FromWorker[] = [];
    const host = new EngineHost({
      fetchFor: () => async (path) => JSON.parse(readFileSync(join(DATA, path), 'utf8')) as unknown,
      post: (m) => posts.push(m),
    });
    host.handle({ type: 'init', dataRoot: '/data/', limitBytes: DESKTOP_CACHE_BYTES });
    let seq = 0;
    let largest = 0;
    let rows = 0;
    let replies = 0;
    const started = performance.now();
    for (const t of [1000, 1450, 1500, 1550, 1900]) {
      for (const span of [50, 200, 1000]) {
        for (const v of VIEWS) {
          const regions = v.zoom < 3 ? REGIONS : [null];
          for (const region of regions) {
            for (const lang of ['en', 'it'] as const) {
              posts.length = 0;
              host.handle({ type: 'query', seq: ++seq, query: { t, span, ...v, lang, region } });
              const latest = () => posts.filter((p): p is Reply => p.type === 'reply' && p.seq === seq).at(-1);
              await settle(latest);
              const reply = latest();
              expect(reply, `a reply for ${t}/${span}/${region}`).toBeDefined();
              expect(reply!.load.ready, `the chunks for ${t}/${span} loaded`).toBe(true);
              expect(reply!.here.length).toBeLessThanOrEqual(10);
              expect(reply!.meanwhile.length).toBeLessThanOrEqual(10);
              const bytes = new TextEncoder().encode(JSON.stringify(reply)).length;
              largest = Math.max(largest, bytes);
              rows = Math.max(rows, reply!.here.length + reply!.meanwhile.length);
              replies++;
            }
          }
        }
      }
    }
    console.info(`lists-data: ${replies} replies, largest ${largest} B, at most ${rows} rows, ${Math.round(performance.now() - started)} ms`);
    expect(rows, 'the sweep fills the lists').toBeGreaterThanOrEqual(15);
    expect(largest).toBeLessThanOrEqual(REPLY_CAP_BYTES);
  }, 120_000);
});
