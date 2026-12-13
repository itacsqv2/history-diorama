/**
 * The probe step of the data build (#153, design 3.7, AC-11). It runs the real engine on a fixed list of
 * probe views and prints what each view displays, as counts. It measures only: the thresholds, the warnings
 * and the failures are decided by `pipeline/publish/probes.py`, which also owns the list of views.
 *
 *   node --import ./scripts/ts-hooks.mjs scripts/probe-views.ts < {"dataDir": "...", "views": [...]}
 *
 * stdin is one JSON object: `dataDir`, a built `public/data` folder, and `views`, each
 * `{name, t, span, bbox, zoom, cap, centre}`. stdout is one JSON object (`ProbeOutput`). It reads files only,
 * writes none and opens no connection. The output carries no record ID: regions, domains, counts and scores.
 * On a failure it prints one line to stderr, with anything shaped like an ID replaced, and exits 1.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CHUNK_INDEX_PATH, LIST_REGION_CAP, LIST_ROWS, MAX_MARKERS, REGION_AREA_BELOW_ZOOM, SpatiotemporalEngine, checkChunk,
  checkChunkIndex, type Bbox, type Cap, type QueryResult,
} from '@diorama/engine';
import { REGIONS, decodeRegionGrid, regionAt, type HistoricalEvent, type Region, type RegionLookup } from '@diorama/schema';

/** One probe view: a literal engine query, plus the map centre the app would look the region up at. */
export interface ProbeView {
  name: string;
  t: number;
  span: number;
  bbox: Bbox;
  zoom: number;
  cap: Cap | null;
  centre: [number, number];
}

export interface ListCounts {
  rows: number;
  byRegion: Record<string, number>;
  domains: number;
}

export interface ViewMeasure {
  name: string;
  /** The centre's region below `REGION_AREA_BELOW_ZOOM`, else null ("here" is the view). */
  region: Region | null;
  markers: { count: number; byRegion: Record<string, number>; byDomain: Record<string, number> };
  here: ListCounts;
  meanwhile: ListCounts;
  /** Distinct events shown (markers and both lists), and how many of them have an Italian title. */
  italian: { shown: number; withItalian: number };
  /** Per region with candidates: how many (at most `LIST_ROWS`) and the best score, from a region-mode query. */
  candidates: Record<string, { count: number; best: number }>;
}

export interface ProbeOutput {
  listRegionCap: number;
  listRows: number;
  maxMarkers: number;
  events: number;
  views: ViewMeasure[];
}

/** The bbox of the candidate queries: the whole Earth. In region mode "here" does not read it. */
const WORLD: Bbox = [-180, -85, 180, 85];
/** The zoom of the candidate queries: below `REGION_AREA_BELOW_ZOOM`, so "here" is one whole region. */
const CANDIDATE_ZOOM = 2;

function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1;
  return out;
}

function listCounts(rows: QueryResult['here']): ListCounts {
  return {
    rows: rows.length,
    byRegion: countBy(rows, (r) => r.event.region),
    domains: new Set(rows.map((r) => r.event.domain)).size,
  };
}

/** Runs every view on one engine. Candidates are computed once per `t` and `span`. */
export function measure(engine: SpatiotemporalEngine, grid: RegionLookup, views: readonly ProbeView[]): ViewMeasure[] {
  const candidateMemo = new Map<string, ViewMeasure['candidates']>();
  const candidatesAt = (t: number, span: number): ViewMeasure['candidates'] => {
    const key = `${t}|${span}`;
    let found = candidateMemo.get(key);
    if (!found) {
      found = {};
      for (const region of REGIONS) {
        const { here } = engine.query({ t, span, bbox: WORLD, zoom: CANDIDATE_ZOOM, region });
        if (here.length > 0) found[region] = { count: here.length, best: here[0].event.relevance.score };
      }
      candidateMemo.set(key, found);
    }
    return found;
  };
  return views.map((v) => {
    const region = v.zoom < REGION_AREA_BELOW_ZOOM ? regionAt(grid, v.centre[0], v.centre[1]) : null;
    const result = engine.query({ t: v.t, span: v.span, bbox: v.bbox, zoom: v.zoom, ...(v.cap ? { cap: v.cap } : {}), region });
    const shown = new Map<string, HistoricalEvent>();
    for (const e of [...result.markers.map((m) => m.event), ...result.here.map((r) => r.event), ...result.meanwhile.map((r) => r.event)]) {
      shown.set(e.id, e);
    }
    return {
      name: v.name,
      region,
      markers: {
        count: result.markers.length,
        byRegion: countBy(result.markers, (m) => m.event.region),
        byDomain: countBy(result.markers, (m) => m.event.domain),
      },
      here: listCounts(result.here),
      meanwhile: listCounts(result.meanwhile),
      italian: { shown: shown.size, withItalian: [...shown.values()].filter((e) => typeof e.title.it === 'string').length },
      candidates: candidatesAt(v.t, v.span),
    };
  });
}

/** Every event of a built `public/data`, from every chunk; the engine deduplicates the copies chunks repeat. */
export function loadEvents(dataDir: string): HistoricalEvent[] {
  const read = (path: string): unknown => JSON.parse(readFileSync(join(dataDir, path), 'utf8'));
  const events: HistoricalEvent[] = [];
  for (const entry of checkChunkIndex(read(CHUNK_INDEX_PATH))) events.push(...checkChunk(read(entry.path), entry));
  return events;
}

export function run(input: { dataDir: string; views: ProbeView[] }): ProbeOutput {
  const loaded = loadEvents(input.dataDir);
  const engine = new SpatiotemporalEngine(loaded);
  const grid = decodeRegionGrid(JSON.parse(readFileSync(join(input.dataDir, 'regions.json'), 'utf8')));
  const views = measure(engine, grid, input.views);
  const events = new Set(loaded.map((e) => e.id)).size;
  return { listRegionCap: LIST_REGION_CAP, listRows: LIST_ROWS, maxMarkers: MAX_MARKERS, events, views };
}

/** Text that looks like a record ID, replaced in the one error line (#118: errors carry counts, never IDs). */
const ID_TEXT = /(?:wd|noaa-eq|cliopatria|test):\S*|Q[0-9]\S*/g;

export function redact(message: string): string {
  return message.replace(ID_TEXT, '<id>');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8')) as { dataDir: string; views: ProbeView[] };
    process.stdout.write(JSON.stringify(run(input)));
  } catch (error) {
    const e = error instanceof Error ? error : new Error(String(error));
    process.stderr.write(`probe-views: ${e.name}: ${redact(e.message).split('\n')[0]}\n`);
    process.exit(1);
  }
}
