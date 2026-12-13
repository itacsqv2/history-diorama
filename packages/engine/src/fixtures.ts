/** Test fixtures for the engine. Not exported from the package. */
import { DOMAINS, REGIONS, type HistoricalEvent } from '@diorama/schema';

export interface PointSpec {
  id: string;
  lon: number;
  lat: number;
  start: number;
  /** Omit for an ongoing event (end +∞). Defaults to `start + 1` when `end` is not given at all. */
  end?: number | null;
  precisionYears?: number;
  score?: number;
  minZoom?: number;
  /** Defaults to `politics`. */
  domain?: HistoricalEvent['domain'];
  /** Defaults to `europe`. */
  region?: HistoricalEvent['region'];
  /** Defaults to `unreviewed`. */
  verification?: HistoricalEvent['verification'];
}

/** A valid `HistoricalEvent` with a point geometry. Only the fields the engine reads vary. */
export function point({
  id, lon, lat, start, end, precisionYears = 1, score = 0.5, minZoom = 0, domain = 'politics', region = 'europe',
  verification = 'unreviewed',
}: PointSpec): HistoricalEvent {
  const interval = end === null ? { start } : { start, end: end ?? start + 1 };
  return {
    id: id.includes(':') ? id : `test:${id}`,
    title: { en: id },
    interval,
    precisionYears,
    geometry: { type: 'Point', coordinates: [lon, lat] },
    entityIds: [],
    personIds: [],
    domain,
    region,
    relevance: { score, signals: { 'language-breadth': score } },
    minZoom,
    relatedIds: [],
    sources: [{ sourceId: 'test:source-a' }],
    mediaIds: [],
    verification,
  };
}

/** Deterministic PRNG (mulberry32), so fixtures never depend on `Math.random`. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** The 3.9 benchmark query: the whole world at 1500 CE, a 4,000-year window, so the focus window is 1400 to 1600. */
export const BENCH_QUERY = { t: 1500, span: 4000, bbox: [-180, -85, 180, 85] as const, zoom: 2 };

/**
 * `count` events spread over the inhabited world, each starting between 1400 and 1600, so every one
 * is in view and in the focus window of `BENCH_QUERY`. `minZoom` follows relevance as the spike did:
 * relevance 1 shows from zoom 0, relevance 0 from zoom 11.
 */
export function seededEvents(count: number, seed = 54): HistoricalEvent[] {
  const rand = seeded(seed);
  const precisions = [1, 1, 1, 1, 1 / 12, 10, 100];
  const out: HistoricalEvent[] = [];
  for (let i = 0; i < count; i++) {
    const score = Math.round(rand() * 1000) / 1000;
    const precisionYears = precisions[Math.floor(rand() * precisions.length)];
    const start = 1400 + Math.floor(rand() * 200);
    out.push(
      point({
        id: `bench-${i}`,
        lon: Math.round((rand() * 360 - 180) * 1e4) / 1e4,
        lat: Math.round((rand() * 130 - 55) * 1e4) / 1e4,
        start,
        end: start + Math.max(1, precisionYears),
        precisionYears,
        score,
        minZoom: Math.round((1 - score) * 11),
      }),
    );
  }
  return out;
}

/**
 * `seededEvents`, each with a domain and a region drawn from the same seed, for the world-view balance
 * (#126). `seededEvents` itself stays all `europe` and `politics`, so the fingerprint and the bench stay
 * comparable with earlier runs.
 */
export function mixedEvents(count: number, seed = 126): HistoricalEvent[] {
  const rand = seeded(seed);
  return seededEvents(count, seed).map((e) => ({
    ...e,
    domain: DOMAINS[Math.floor(rand() * DOMAINS.length)],
    region: REGIONS[Math.floor(rand() * REGIONS.length)],
  }));
}
