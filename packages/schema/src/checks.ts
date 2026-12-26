import { findDuplicateIds } from './ids';
import { DRESS_ERAS, REGION_GRID, REGIONS } from './schemas';
import { hasForbiddenChars } from './text';

/**
 * Error kinds. The Python validator (`pipeline/schema/validate.py`) reports the same kinds for the same
 * input; the shared fixtures in `packages/schema/fixtures/invalid` prove it.
 */
export type ErrorKind =
  | 'schema' | 'interval-order' | 'coordinate-range' | 'url-not-https'
  | 'licence-missing' | 'forbidden-character' | 'duplicate-id' | 'detail-id-mismatch'
  | 'redirect-self' | 'redirect-chain' | 'region-grid'
  | 'file-order' | 'file-reference' | 'ring-open' | 'cell-id' | 'count-sum' | 'certainty-basis' | 'flow-periods'
  | 'journey-cite';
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

type Add = (kind: ErrorKind, path: string, message: string) => void;

/** The checks every value gets, wherever it sits: forbidden characters, finite numbers, interval order, point range, https links. */
function walkValue(value: unknown, path: string, add: Add, urlKeys: ReadonlySet<string>): void {
  const walk = (v: unknown, p: string) => walkValue(v, p, add, urlKeys);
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
    if (urlKeys.has(k) && typeof v === 'string' && !HTTPS_URL.test(v)) add('url-not-https', `${path}/${k}`, 'URL must be https:// with a host');
    walk(v, `${path}/${k}`);
  }
}

/** Checks a JSON Schema cannot express. Runs on every record, whether or not it passed the schema. */
export function checkRecords(kind: string, records: readonly unknown[]): ValidationError[] {
  const errors: ValidationError[] = [];
  const add = (kind: ErrorKind, path: string, message: string) => errors.push({ kind, path, message });

  const walk = (value: unknown, path: string) => walkValue(value, path, add, URL_KEYS);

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

/** Fields of the deep-time files that hold a link a reader may follow (#252). */
const FILE_URL_KEYS = new Set(['doi', 'licenseUrl', 'sourceUrl', 'objectUrl']);
/** In a record `basis` is a link (a review entry's evidence); in the flows file it is a word (`endpoints`), so the file walk leaves it out (#270). */
const FILE_LINK_KEYS = new Set([...URL_KEYS, ...FILE_URL_KEYS].filter((k) => k !== 'basis'));

/**
 * The code checks of a deep-time file (#252), after the schema: the walk of `checkRecords` (forbidden characters,
 * finite numbers, https links in `FILE_URL_KEYS`), then the rules of each file. Paths start at the document, for example `/slices/3`.
 * Error kinds: `file-order` (out of order), `file-reference` (a name or path that points at nothing, or at the wrong thing),
 * `duplicate-id`, `interval-order` (`fromMa` after `toMa`, a stage whose `bAge` is not above its `tAge`), `coordinate-range`, `ring-open`,
 * `cell-id` (a cell that is not the canonical id of its hexagon), `count-sum` (`occurrences` is not the sum of the cells),
 * `certainty-basis` (a `certain` flow segment whose basis is `endpoints` or `model`, #270).
 * `journey-cite` (a journey step with a note and no cite).
 */
export function checkFile(name: string, doc: unknown): ValidationError[] {
  const errors: ValidationError[] = [];
  const add: Add = (kind, path, message) => errors.push({ kind, path, message });
  walkValue(doc, '', add, FILE_LINK_KEYS);
  if (!isObject(doc)) return errors;
  if (name === 'PaleoIndex') checkPaleoIndex(doc, add);
  if (name === 'PaleoSlice') checkPaleoSlice(doc, add);
  if (name === 'CosmosEpochs') checkCosmosEpochs(doc, add);
  if (name === 'FossilOccurrences') checkFossils(doc, add);
  if (name === 'DressShard') checkDress(doc, add);
  if (name === 'Flows') checkFlows(doc, add);
  if (name === 'Roads') checkRoads(doc, add);
  if (name === 'Journey') checkJourney(doc, add);
  if (name === 'JourneyIndex') checkJourneyIndex(doc, add);
  if (name === 'FirstAppearances') checkFirstAppearances(doc, add);
  return errors;
}

/**
 * The first-appearance file's rules (#247): appearances oldest first (by `firstMaxMa`, then `firstMinMa`, then ID) and extinctions
 * oldest first (by `ageMa`, then ID), no ID twice, each age range in order, and slices youngest first with one per age.
 */
function checkFirstAppearances(doc: Record<string, unknown>, add: Add): void {
  const seen = new Set<string>();
  const once = (id: unknown, path: string) => {
    if (typeof id !== 'string') return;
    if (seen.has(id)) add('duplicate-id', path, `${id} is listed twice`);
    seen.add(id);
  };
  let last: [number, number, string] | null = null;
  objects(doc.appearances).forEach((a, i) => {
    const path = `/appearances/${i}`;
    once(a.id, `${path}/id`);
    if (isNumber(a.firstMaxMa) && isNumber(a.firstMinMa)) {
      if (a.firstMinMa > a.firstMaxMa) add('interval-order', path, `firstMinMa ${a.firstMinMa} is above firstMaxMa ${a.firstMaxMa}`);
      const key: [number, number, string] = [-a.firstMaxMa, -a.firstMinMa, String(a.id)];
      if (last && (last[0] > key[0] || (last[0] === key[0] && (last[1] > key[1] || (last[1] === key[1] && last[2] >= key[2]))))) {
        add('file-order', path, 'appearances are not sorted by age, oldest first');
      }
      last = key;
    }
    const place = isObject(a.place) ? a.place : null;
    if (!place) return;
    const range = Array.isArray(place.rangeMa) ? place.rangeMa : [];
    if (isNumber(range[0]) && isNumber(range[1]) && range[1] > range[0]) add('interval-order', `${path}/place/rangeMa`, `${range[1]} is above ${range[0]}`);
    let lastAge = -Infinity;
    (Array.isArray(place.slices) ? place.slices : []).forEach((s: unknown, j) => {
      if (!Array.isArray(s) || !isNumber(s[0])) return;
      if (!(s[0] > lastAge)) add('file-order', `${path}/place/slices/${j}`, 'slices are not youngest first, or one age repeats');
      lastAge = s[0];
    });
  });
  let lastEvent: [number, string] | null = null;
  objects(doc.extinctions).forEach((e, i) => {
    once(e.id, `/extinctions/${i}/id`);
    if (!isNumber(e.ageMa)) return;
    const key: [number, string] = [-e.ageMa, String(e.id)];
    if (lastEvent && (lastEvent[0] > key[0] || (lastEvent[0] === key[0] && lastEvent[1] >= key[1]))) add('file-order', `/extinctions/${i}`, 'extinctions are not sorted by age, oldest first');
    lastEvent = key;
  });
}

const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);

/** Slices sorted by age then model, one per model and age and one per age, each naming a model whose range holds the age and its own path. */
function checkPaleoIndex(doc: Record<string, unknown>, add: Add): void {
  const models = new Map<string, Record<string, unknown>>();
  (Array.isArray(doc.models) ? doc.models : []).forEach((m, i) => {
    if (!isObject(m) || typeof m.id !== 'string') return;
    if (models.has(m.id)) add('duplicate-id', `/models/${i}/id`, `${m.id} is listed twice`);
    models.set(m.id, m);
    if (isNumber(m.fromMa) && isNumber(m.toMa) && m.fromMa > m.toMa) add('interval-order', `/models/${i}`, `fromMa ${m.fromMa} is after toMa ${m.toMa}`);
  });
  let last: [number, string] | null = null;
  const seenAge = new Map<number, number>();
  (Array.isArray(doc.slices) ? doc.slices : []).forEach((s, i) => {
    if (!isObject(s) || !isNumber(s.ageMa) || typeof s.model !== 'string') return;
    const m = models.get(s.model);
    if (!m) add('file-reference', `/slices/${i}/model`, `${s.model} is not in models`);
    else if (isNumber(m.fromMa) && isNumber(m.toMa) && (s.ageMa < m.fromMa || s.ageMa > m.toMa)) {
      add('file-reference', `/slices/${i}/ageMa`, `${s.ageMa} Ma is outside ${s.model} (${m.fromMa} to ${m.toMa} Ma)`);
    }
    if (typeof s.path === 'string' && s.path !== `paleo/${s.model}/${s.ageMa}.json`) {
      add('file-reference', `/slices/${i}/path`, `${s.path} is not paleo/${s.model}/${s.ageMa}.json`);
    }
    if (seenAge.has(s.ageMa)) add('duplicate-id', `/slices/${i}/ageMa`, `${s.ageMa} Ma also at /slices/${seenAge.get(s.ageMa)}`);
    else seenAge.set(s.ageMa, i);
    if (last && (s.ageMa < last[0] || (s.ageMa === last[0] && s.model < last[1]))) add('file-order', `/slices/${i}`, 'slices are not sorted by age, then model');
    last = [s.ageMa, s.model];
  });
}

/** Positions inside ±180, ±90, and rings that end where they start. */
function checkPaleoSlice(doc: Record<string, unknown>, add: Add): void {
  const geometry = doc.geometry;
  if (!isObject(geometry) || !Array.isArray(geometry.coordinates)) return;
  geometry.coordinates.forEach((polygon: unknown, i) => {
    if (!Array.isArray(polygon)) return;
    polygon.forEach((ring: unknown, j) => {
      if (!Array.isArray(ring)) return;
      const path = `/geometry/coordinates/${i}/${j}`;
      ring.forEach((p: unknown, k) => {
        if (Array.isArray(p) && isNumber(p[0]) && isNumber(p[1]) && Number.isFinite(p[0]) && Number.isFinite(p[1])
          && (p[0] < -180 || p[0] > 180 || p[1] < -90 || p[1] > 90)) {
          add('coordinate-range', `${path}/${k}`, `[${p[0]}, ${p[1]}] is outside ±180, ±90`);
        }
      });
      // Compared as numbers: `5` and `5.0`, `0` and `-0.0` are the same position, as in Python.
      const first: unknown = ring[0];
      const end: unknown = ring[ring.length - 1];
      if (ring.length > 0 && !(Array.isArray(first) && Array.isArray(end) && first[0] === end[0] && first[1] === end[1])) add('ring-open', path, 'a ring ends where it starts');
    });
  });
}

/** Unique row and image ids, the Big Bang first (`ageAt` reads `rows[0]`), rows in time order, and an image's row. */
function checkCosmosEpochs(doc: Record<string, unknown>, add: Add): void {
  const rows = new Map<string, number>();
  let last = -Infinity;
  const first = objects(doc.rows)[0];
  if (first && isNumber(first.ageAfterBigBangYears) && first.ageAfterBigBangYears !== 0) add('file-order', '/rows/0', 'the first row is not the Big Bang (age 0)');
  objects(doc.rows).forEach((r, i) => {
    if (typeof r.id === 'string') {
      if (rows.has(r.id)) add('duplicate-id', `/rows/${i}/id`, `${r.id} also at /rows/${rows.get(r.id)}`);
      else rows.set(r.id, i);
    }
    if (isNumber(r.ageAfterBigBangYears)) {
      if (r.ageAfterBigBangYears < last) add('file-order', `/rows/${i}`, 'rows are not in time order');
      last = Math.max(last, r.ageAfterBigBangYears);
    }
  });
  const images = new Set<string>();
  objects(doc.images).forEach((im, i) => {
    if (typeof im.id === 'string') {
      if (images.has(im.id)) add('duplicate-id', `/images/${i}/id`, `${im.id} is listed twice`);
      images.add(im.id);
    }
    if (typeof im.rowId === 'string' && !rows.has(im.rowId)) add('file-reference', `/images/${i}/rowId`, `${im.rowId} is not a row`);
  });
}

/** A journey step that has a note cites at least one record (#271): nothing is said without a source. */
function checkJourney(doc: Record<string, unknown>, add: Add): void {
  objects(doc.steps).forEach((s, i) => {
    if (s.note !== undefined && !(Array.isArray(s.cites) && s.cites.length > 0)) add('journey-cite', `/steps/${i}`, 'a step with a note cites no record');
  });
}

/** The journey list is sorted by `id`, one row per path (#271). */
function checkJourneyIndex(doc: Record<string, unknown>, add: Add): void {
  let previous: string | null = null;
  objects(doc.journeys).forEach((j, i) => {
    if (typeof j.id !== 'string') return;
    if (previous === j.id) add('duplicate-id', `/journeys/${i}/id`, `${j.id} is listed twice`);
    else if (previous !== null && previous > j.id) add('file-order', `/journeys/${i}`, 'journeys are not sorted by id');
    previous = j.id;
    if (isNumber(j.firstYear) && isNumber(j.lastYear) && j.firstYear > j.lastYear) add('interval-order', `/journeys/${i}`, `firstYear ${j.firstYear} is after lastYear ${j.lastYear}`);
  });
}

/**
 * The fossil file's rules (#252): stages oldest first and not overlapping, slices youngest first, each slice's model listed,
 * cells sorted and unique, a canonical cell id (the centre longitude in [-180, 180), a row no further than the pole's), and each
 * slice's `occurrences` equal to the sum of its cells. A cell id is canonical as `wrap_cell` of `pipeline/pbdb.py` makes it.
 */
function checkFossils(doc: Record<string, unknown>, add: Add): void {
  const grid = isObject(doc.grid) ? doc.grid : {};
  const width = isNumber(grid.widthDegreesAtEquator) ? Math.round(360 / grid.widthDegreesAtEquator) : NaN;
  const maxRow = isNumber(grid.cellSize) && grid.cellSize > 0 ? Math.ceil(1 / (1.5 * grid.cellSize)) + 1 : NaN;
  const models = isObject(doc.models) ? doc.models : {};
  let previous: Record<string, unknown> | null = null;
  objects(doc.stages).forEach((s, i) => {
    if (isNumber(s.bAge) && isNumber(s.tAge) && !(s.bAge > s.tAge)) add('interval-order', `/stages/${i}`, `bAge ${s.bAge} is not above tAge ${s.tAge}`);
    if (previous && isNumber(previous.tAge) && isNumber(s.bAge) && !(previous.tAge >= s.bAge)) add('file-order', `/stages/${i}`, 'stages are not oldest first, or they overlap');
    previous = s;
    let lastAge = -Infinity;
    objects(s.slices).forEach((w, j) => {
      const path = `/stages/${i}/slices/${j}`;
      if (isNumber(w.ageMa)) {
        if (!(w.ageMa > lastAge)) add('file-order', path, 'slices are not youngest first, or one age repeats');
        lastAge = w.ageMa;
      }
      if (typeof w.model === 'string' && !Object.hasOwn(models, w.model)) add('file-reference', `${path}/model`, `${w.model} is not in models`);
      let sum = 0;
      let last: [number, number] | null = null;
      (Array.isArray(w.cells) ? w.cells : []).forEach((c: unknown, k) => {
        if (!Array.isArray(c) || !Number.isInteger(c[0]) || !Number.isInteger(c[1]) || !Number.isInteger(c[2])) return;
        const [q, r, n] = c as [number, number, number];
        sum += n;
        if (Number.isFinite(width) && width > 0 && (Math.floor((2 * q + r + width) / (2 * width)) !== 0 || (Number.isFinite(maxRow) && Math.abs(r) > maxRow))) {
          add('cell-id', `${path}/cells/${k}`, `[${q}, ${r}] is not the canonical id of a cell`);
        }
        if (last && !(last[0] < q || (last[0] === q && last[1] < r))) add('file-order', `${path}/cells/${k}`, 'cells are not sorted by q, then r, or one repeats');
        last = [q, r];
      });
      if (isNumber(w.occurrences) && Array.isArray(w.cells) && w.occurrences !== sum) add('count-sum', `${path}/occurrences`, `${w.occurrences} is not the sum of the cells, ${sum}`);
    });
  });
}

/** Era bounds in the museum's years, `[from, to)`, in the order of `DRESS_ERAS`. Same table as `pipeline/dress/eras.py`. */
const DRESS_BOUNDS: Record<string, [number, number]> = {
  'before-0': [-Infinity, 0], '0-1000': [0, 1000], '1000-1500': [1000, 1500], '1500-1800': [1500, 1800], '1800-on': [1800, Infinity],
};
const DRESS_SOURCE_OF: Record<string, string> = { met: 'src:met-open-access', cleveland: 'src:cleveland-open-access' };
/** Per museum key: its name, the hosts of its object pages and the licence its records carry. */
const DRESS_MUSEUM: Record<string, { name: string; hosts: string[]; license: string }> = {
  met: { name: 'The Metropolitan Museum of Art', hosts: ['www.metmuseum.org'], license: 'CC0-1.0' },
  cleveland: { name: 'The Cleveland Museum of Art', hosts: ['clevelandart.org', 'www.clevelandart.org'], license: 'CC0-1.0' },
};
const DRESS_LICENCE_URL: Record<string, string> = {
  'CC0-1.0': 'https://creativecommons.org/publicdomain/zero/1.0/',
  'LicenseRef-PublicDomain': 'https://creativecommons.org/publicdomain/mark/1.0/',
};

/**
 * A clothing shard (#280): items sorted by id and unique (`file-order`, `duplicate-id`); each item's source, thumb and
 * image agree with its id (`file-reference`); its `begin` is not after its `end` (`interval-order`) and the mid-point is in the
 * shard's era (`file-reference`); `sources` lists exactly the sources of the items and `eligible` is not below the number
 * of items (`file-reference`).
 */
function checkDress(doc: Record<string, unknown>, add: Add): void {
  const bounds = typeof doc.era === 'string' && (DRESS_ERAS as readonly string[]).includes(doc.era) ? DRESS_BOUNDS[doc.era] : null;
  const seen = new Map<string, number>();
  const used = new Set<string>();
  let last = '';
  objects(doc.items).forEach((it, i) => {
    const path = `/items/${i}`;
    if (typeof it.id !== 'string') return;
    if (seen.has(it.id)) add('duplicate-id', `${path}/id`, `${it.id} also at /items/${seen.get(it.id)}`);
    else seen.set(it.id, i);
    if (it.id < last) add('file-order', path, 'items are not sorted by id');
    last = it.id;
    const [src, num] = it.id.split(':');
    if (typeof it.source === 'string') {
      used.add(it.source);
      if (it.source !== DRESS_SOURCE_OF[src]) add('file-reference', `${path}/source`, `${it.source} is not the source of ${it.id}`);
    }
    const museum = DRESS_MUSEUM[src];
    if (museum) {
      if (typeof it.museum === 'string' && it.museum !== museum.name) add('file-reference', `${path}/museum`, `${it.museum} is not the museum of ${it.id}`);
      if (typeof it.objectUrl === 'string' && !museum.hosts.includes(it.objectUrl.split('/')[2] ?? '')) add('file-reference', `${path}/objectUrl`, `${it.objectUrl} is not a page of ${museum.name}`);
      if (typeof it.license === 'string' && it.license !== museum.license) add('file-reference', `${path}/license`, `${it.license} is not the licence of ${src} records`);
    }
    if (typeof it.license === 'string' && typeof it.licenseUrl === 'string' && DRESS_LICENCE_URL[it.license] !== it.licenseUrl) {
      add('file-reference', `${path}/licenseUrl`, `${it.licenseUrl} is not the page of ${it.license}`);
    }
    for (const [key, px] of [['thumb', 240], ['image', 960]] as const) {
      const want = `img/${src}-${num}-${px}.webp`;
      if (typeof it[key] === 'string' && it[key] !== want) add('file-reference', `${path}/${key}`, `${it[key]} is not ${want}`);
    }
    const d = it.date;
    if (isObject(d) && isNumber(d.begin) && isNumber(d.end)) {
      if (d.begin > d.end) add('interval-order', `${path}/date`, `begin ${d.begin} is after end ${d.end}`);
      else if (bounds) {
        const mid = (d.begin + d.end) / 2;
        if (!(mid >= bounds[0] && mid < bounds[1])) add('file-reference', `${path}/date`, `${d.begin} to ${d.end} is not in the era ${String(doc.era)}`);
      }
    }
  });
  if (Array.isArray(doc.sources) && (doc.sources.length !== used.size || !doc.sources.every((s) => typeof s === 'string' && used.has(s)))) {
    add('file-reference', '/sources', 'sources are not exactly the sources of the items');
  }
  if (isNumber(doc.eligible) && Array.isArray(doc.items) && doc.eligible < doc.items.length) add('file-reference', '/eligible', 'eligible is below the number of items');
}

/**
 * The roads file's rules (#270 PR 3): unique source and road ids; roads in id order; `t0` before `t1`; every vertex inside
 * [-180, 180] and [-90, 90] (no road crosses the antimeridian, so there is no continuous longitude as in the flows file); and a road
 * dated by `span` carries exactly the file's `span`, so the "undated" claim cannot be made with other numbers.
 */
function checkRoads(doc: Record<string, unknown>, add: Add): void {
  const sources = new Set<string>();
  objects(doc.sources).forEach((s, i) => {
    if (typeof s.id !== 'string') return;
    if (sources.has(s.id)) add('duplicate-id', `/sources/${i}/id`, `${s.id} is listed twice`);
    sources.add(s.id);
  });
  const span = isObject(doc.span) ? doc.span : null;
  const ids = new Set<number>();
  let last = -1;
  (Array.isArray(doc.roads) ? doc.roads : []).forEach((r: unknown, i) => {
    if (!Array.isArray(r)) return;
    const path = `/roads/${i}`;
    const [id, , , , dating, t0, t1, lines] = r;
    if (isNumber(id)) {
      if (ids.has(id)) add('duplicate-id', `${path}/0`, `${id} is listed twice`);
      ids.add(id);
      if (id < last) add('file-order', path, 'roads are not sorted by id');
      last = id;
    }
    if (isNumber(t0) && isNumber(t1) && !(t0 < t1)) add('interval-order', path, `t0 ${t0} is not before t1 ${t1}`);
    if (span && dating === 'span' && (t0 !== span.t0 || t1 !== span.t1)) add('file-reference', `${path}/4`, 'a road dated by span does not carry the span of the file');
    (Array.isArray(lines) ? lines : []).forEach((line: unknown, j) => {
      (Array.isArray(line) ? line : []).forEach((p: unknown, k) => {
        if (Array.isArray(p) && isNumber(p[0]) && isNumber(p[1]) && Number.isFinite(p[0]) && Number.isFinite(p[1])
          && (p[0] < -180 || p[0] > 180 || p[1] < -90 || p[1] > 90)) {
          add('coordinate-range', `${path}/7/${j}/${k}`, `[${p[0]}, ${p[1]}] is outside ±180, ±90`);
        }
      });
    });
  });
}

/**
 * `flow-periods` (#270): a trade segment has `periods` and no other segment has. Each period is `[t0, t1, voyages]` with `t0` before `t1` and at
 * least one voyage, they are in order of `t0`, and the segment runs from the first `t0` to the latest `t1`.
 */
function checkPeriods(f: Record<string, unknown>, s: Record<string, unknown>, path: string, add: Add): void {
  if ((f.kind === 'trade') !== (s.periods !== undefined)) {
    add('flow-periods', path, f.kind === 'trade' ? 'a trade segment needs periods' : 'only a trade segment has periods');
    return;
  }
  if (!Array.isArray(s.periods) || !s.periods.length || !s.periods.every((p): p is number[] => Array.isArray(p) && p.length === 3 && p.every(isNumber))) return;
  const periods = s.periods;
  const wrong = periods.findIndex((p, k) => !(p[0]! < p[1]!) || p[2]! < 1 || (k > 0 && p[0]! <= periods[k - 1]![0]!));
  if (wrong >= 0) add('flow-periods', `${path}/periods/${wrong}`, 'a period needs t0 before t1, a voyage, and a later t0 than the one before');
  else if (s.t0 !== periods[0]![0] || s.t1 !== Math.max(...periods.map((p) => p[1]!))) add('flow-periods', path, 'the segment does not run from its first period to its last');
}

/**
 * The flows file's rules (#270): unique source, flow and segment ids; each segment's `sourceId` listed in `sources`; `t0`
 * before `t1`; a `certain` segment never on the basis `endpoints` or `model` (a drawn guess is not a fact); positions
 * inside [-360, 360] and [-90, 90] (a longitude may pass 180 so an arc across the antimeridian stays in one piece); and
 * flows ordered by the `t0` of their first segment, then by id. A flow's `from.point` and `to.point` are inside [-180, 180] and
 * [-90, 90]; `line[-1][0]` may still differ from `to.point[0]` by 360.
 */
function checkFlows(doc: Record<string, unknown>, add: Add): void {
  const sources = new Set<string>();
  objects(doc.sources).forEach((s, i) => {
    if (typeof s.id !== 'string') return;
    if (sources.has(s.id)) add('duplicate-id', `/sources/${i}/id`, `${s.id} is listed twice`);
    sources.add(s.id);
  });
  const ids = new Map<string, string>();
  let last: [number, string] | null = null;
  objects(doc.flows).forEach((f, i) => {
    if (typeof f.id === 'string') {
      if (ids.has(f.id)) add('duplicate-id', `/flows/${i}/id`, `${f.id} also at ${ids.get(f.id)}`);
      else ids.set(f.id, `/flows/${i}`);
    }
    objects(f.segments).forEach((s, j) => {
      const path = `/flows/${i}/segments/${j}`;
      if (typeof s.id === 'string') {
        if (ids.has(s.id)) add('duplicate-id', `${path}/id`, `${s.id} also at ${ids.get(s.id)}`);
        else ids.set(s.id, path);
      }
      if (isNumber(s.t0) && isNumber(s.t1) && !(s.t0 < s.t1)) add('interval-order', path, `t0 ${s.t0} is not before t1 ${s.t1}`);
      if (s.certainty === 'certain' && (s.basis === 'endpoints' || s.basis === 'model')) {
        add('certainty-basis', `${path}/certainty`, `a segment on the basis ${s.basis} is never certain`);
      }
      checkPeriods(f, s, path, add);
      if (typeof s.sourceId === 'string' && !sources.has(s.sourceId)) add('file-reference', `${path}/sourceId`, `${s.sourceId} is not in sources`);
      (Array.isArray(s.line) ? s.line : []).forEach((p: unknown, k) => {
        if (Array.isArray(p) && isNumber(p[0]) && isNumber(p[1]) && Number.isFinite(p[0]) && Number.isFinite(p[1])
          && (p[0] < -360 || p[0] > 360 || p[1] < -90 || p[1] > 90)) {
          add('coordinate-range', `${path}/line/${k}`, `[${p[0]}, ${p[1]}] is outside ±360, ±90`);
        }
      });
    });
    for (const end of ['from', 'to'] as const) {
      const p = isObject(f[end]) ? f[end].point : undefined;
      if (Array.isArray(p) && isNumber(p[0]) && isNumber(p[1]) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && (p[0] < -180 || p[0] > 180 || p[1] < -90 || p[1] > 90)) {
        add('coordinate-range', `/flows/${i}/${end}/point`, `[${p[0]}, ${p[1]}] is outside ±180, ±90`);
      }
    }
    const first = objects(f.segments)[0];
    if (first && isNumber(first.t0) && typeof f.id === 'string') {
      if (last && (first.t0 < last[0] || (first.t0 === last[0] && f.id < last[1]))) add('file-order', `/flows/${i}`, 'flows are not sorted by t0, then id');
      last = [first.t0, f.id];
    }
  });
}
