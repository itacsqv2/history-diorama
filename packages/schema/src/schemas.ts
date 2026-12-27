/**
 * JSON Schemas (draft 2020-12) for the records of design 3.3. This file is the single source of truth:
 * TypeScript types come from it (`types.ts`), and `npm run schema:emit` writes the JSON copies the
 * Python pipeline reads (`packages/schema/json/`). It has no imports, so Node can run it directly.
 *
 * Shared definitions are inlined, not `$ref`ed, so each emitted file stands alone in both validators.
 * Checks a schema cannot express (interval order, coordinate range, https URLs, a non-blank licence,
 * forbidden characters, duplicate IDs) run in code on both sides: `checks.ts` and `pipeline/schema`.
 */

const DIALECT = 'https://json-schema.org/draft/2020-12/schema';
const BASE = 'https://diorama.local/schema/';

/**
 * Any record ID (INV-7): `wd:Q…`, `wd:Q…#P…` (an event derived from an item's property),
 * `geo:` plus 16 hex characters (a geometry key), or `<source key>:<local id>`, for example `noaa-eq:644`.
 * A local ID is percent-encoded UTF-8 (uppercase hex), so Commons file names fit; `local_id()` in
 * `pipeline/schema/ids.py` builds it. The `test:` source key is reserved for fixtures (fixtures/README.md).
 */
export const ID_PATTERN =
  '^(wd:Q[1-9][0-9]*(#P[1-9][0-9]*)?|geo:[0-9a-f]{16}|(?!wd:|geo:)[a-z][a-z0-9-]*:([A-Za-z0-9._~-]|%[0-9A-F]{2})+)$';
export const WD_ID_PATTERN = '^wd:Q[1-9][0-9]*(#P[1-9][0-9]*)?$';
export const GEO_ID_PATTERN = '^geo:[0-9a-f]{16}$';

const id = { type: 'string', pattern: ID_PATTERN } as const;
const ids = { type: 'array', items: id, uniqueItems: true } as const;
const slug = { type: 'string', pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' } as const;
const text = { type: 'string', minLength: 1 } as const;

/** A language code (BCP 47 subset), design 3.10. */
const lang = { type: 'string', pattern: '^[a-z]{2,3}(-[A-Za-z0-9]+)*$' } as const;
/** Language code to text, design 3.10. A missing language stays missing. */
const langMap = {
  type: 'object',
  propertyNames: { pattern: lang.pattern },
  additionalProperties: text,
  minProperties: 1,
} as const;

/**
 * Half-open `[start, end)` in astronomical decimal years (design 3.2). A missing `end` means "ongoing as
 * of the snapshot" and counts as +∞; it is never filled with a sentinel year (design 3.3).
 * `start < end` is checked in code.
 */
const interval = {
  type: 'object',
  required: ['start'],
  additionalProperties: false,
  properties: { start: { type: 'number' }, end: { type: 'number' } },
} as const;

/**
 * One instant with its precision as a span in years (design 3.2). `calendarNote` names the original calendar
 * of a day-precision date converted to Gregorian; the pipeline writes `julian` only (design 3.2).
 */
const datedValue = {
  type: 'object',
  required: ['value', 'precisionYears'],
  additionalProperties: false,
  properties: { value: { type: 'number' }, precisionYears: { type: 'number', exclusiveMinimum: 0 }, calendarNote: text },
} as const;

/** GeoJSON point, `[longitude, latitude]`. The range is checked in code. */
const point = {
  type: 'object',
  required: ['type', 'coordinates'],
  additionalProperties: false,
  properties: {
    type: { const: 'Point' },
    coordinates: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }], minItems: 2, maxItems: 2 },
  },
} as const;

/** An area drawn elsewhere: a `TemporalGeometry` or `HistoricalEntity` ID. */
const areaRef = {
  type: 'object',
  required: ['type', 'ref'],
  additionalProperties: false,
  properties: { type: { const: 'Area' }, ref: id },
} as const;

/** A citation of a `Source` record, with an optional locator (page, row, property). */
const sourceRef = {
  type: 'object',
  required: ['sourceId'],
  additionalProperties: false,
  properties: { sourceId: id, locator: text },
} as const;
const sourceRefs = { type: 'array', items: sourceRef, minItems: 1 } as const;

/** SPDX licence expression, for example `CC-BY-4.0` or `CC0-1.0`. Blank values are rejected in code. */
const license = { type: 'string', pattern: '^[A-Za-z0-9.+-]+( (AND|OR|WITH) [A-Za-z0-9.+-]+)*$' } as const;
/** Must be `https://` with a host; checked in code so both languages report the same error kind. */
const url = { type: 'string', minLength: 1 } as const;
/** A self-hosted media file, relative to the data root, never containing `..`. */
const mediaPath = { type: 'string', pattern: '^(?!.*\\.\\.)media/[A-Za-z0-9._/-]+$' } as const;

/**
 * A photo of an event, place or entity (#130, #279), in the detail shard only: chunk records omit it. `file` is the
 * self-hosted WebP thumbnail (long side at most 320 px), `width` and `height` its size; `large` is the same image at up
 * to 960 px (`media/<stem>.960.webp`, naming rule in `pipeline/events/photos.py`); `license` is an SPDX id and
 * `licenseName` its short name; `page` is the file's Commons page and `title` its Commons file name; `role` says which
 * Wikidata property named it (P18 photo, P94 coat of arms, P242 locator map). The credit fields are required: a photo
 * without its author, licence and source page is never published.
 */
export const PHOTO_MAX_PX = 320;
export const PHOTO_LARGE_MAX_PX = 960;
export const PHOTO_MAX_COUNT = 4;
/** The licences a photo may carry: CC0, public domain, CC BY and CC BY-SA of any version and port (a country code or
 * IGO; not NC, ND, GFDL). The same pattern is in `pipeline/events/photos.py` and `app/src/panels/Photo.tsx`. */
const photoLicence = {
  type: 'string',
  pattern: '^(CC0-1\\.0|LicenseRef-PublicDomain|CC-BY(-SA)?-[1-4]\\.[05](-(?!ND$|NC$)[A-Z]{2}|-IGO)?)$',
} as const;
const photo = {
  type: 'object',
  required: ['file', 'width', 'height', 'author', 'license', 'licenseName', 'licenseUrl', 'page', 'title'],
  additionalProperties: false,
  properties: {
    file: mediaPath,
    width: { type: 'integer', minimum: 1, maximum: PHOTO_MAX_PX },
    height: { type: 'integer', minimum: 1, maximum: PHOTO_MAX_PX },
    large: {
      type: 'object',
      required: ['file', 'width', 'height'],
      additionalProperties: false,
      properties: {
        file: mediaPath,
        width: { type: 'integer', minimum: 1, maximum: PHOTO_LARGE_MAX_PX },
        height: { type: 'integer', minimum: 1, maximum: PHOTO_LARGE_MAX_PX },
      },
    },
    role: { enum: ['p18', 'p94', 'p242'] },
    /** Commons' usage restrictions of the file (for example `personality`, `insignia`), lower case; the app shows a notice. */
    restrictions: { type: 'array', items: text, uniqueItems: true },
    author: text,
    license: photoLicence,
    licenseName: text,
    licenseUrl: { ...url, pattern: '^https://creativecommons\\.org/' },
    page: { ...url, pattern: '^https://commons\\.wikimedia\\.org/wiki/File:' },
    title: text,
  },
} as const;
/** Every image of an item with two or more (#279): the hero (equal to `photo`) first, at most `PHOTO_MAX_COUNT`. */
const photos = { type: 'array', minItems: 2, maxItems: PHOTO_MAX_COUNT, items: photo } as const;

export const VERIFICATION = ['unreviewed', 'cross-checked', 'reviewed', 'disputed'] as const;
export const BORDER_STATUS = ['administered', 'claimed', 'contested', 'approximate', 'unknown'] as const;
/** Statuses a source must state (D1). `approximate` and `unknown` need no `statusSource`. */
export const SOURCED_BORDER_STATUS = ['administered', 'claimed', 'contested'] as const;
/** PRD-MWA-03. */
export const DOMAINS = [
  'politics', 'war', 'science', 'philosophy', 'religion', 'art', 'economy',
  'medicine', 'technology', 'environment', 'social-history',
] as const;
/** The ten macro-regions of design 3.7. */
export const REGIONS = [
  'europe', 'west-asia-north-africa', 'sub-saharan-africa', 'central-asia', 'south-asia',
  'east-asia', 'southeast-asia', 'northern-america', 'latin-america-caribbean', 'oceania',
] as const;
/** Relevance signals of design 3.7. */
export const RELEVANCE_SIGNALS = [
  'language-breadth', 'curated-inclusion', 'physical-impact', 'cross-region-reach', 'evidence-quality',
] as const;
export const RELATIONSHIP_TYPES = ['located-at', 'created-by', 'participant', 'successor-of', 'part-of'] as const;
/**
 * What DIORAMA did to a source's data, as codes the credits view translates (design 3.4, issue #34).
 * The polity build writes the codes of the steps it ran (`pipeline/polities/era.py`, `CHANGES`).
 * `titles_recased` marks NOAA's re-cased place names (`pipeline/events/noaa.py`, `CHANGES`, issue #117).
 * `plate_reconstructed` and `paleo_simplified` mark the paleogeography slices (`pipeline/paleo.py`, `CHANGES`, issue #200).
 * `occurrences_binned` marks the fossil occurrence counts (`pipeline/pbdb.py`, `CHANGES`, issue #202).
 * `photo_resized` marks the Commons photo thumbnails (`pipeline/events/photos.py`, `CHANGES`, issue #211).
 * `generalised` marks Natural Earth's coarse land outline for the first frame (`pipeline/build.py`, issue #240).
 * `great_circle_arc` marks the lines of `flows/flows.json`, voyages and monastic foundations: an arc DIORAMA draws between two recorded points (`pipeline/flows.py`, issue #270).
 * `voyages_grouped` marks the Dutch East India voyages of `flows/flows.json`, counted by port pair and decade (`pipeline/fetch/voc.py`, issue #270).
 * `points_rounded` marks the places of `flows/flows.json` rounded to 0.01 degree; `rounded` is the finer rounding of the borders' label points (`pipeline/flows.py`, issue #270).
 * `lines_rounded` and `lines_simplified` mark the lines of `roads/roads.json`: rounded to 0.001 degree, simplified by at most 200 m (`pipeline/fetch/roads.py`, issue #378).
 * `area_extract` marks the OpenStreetMap extract of Milan: cut to an area and zoom range, some layers kept (`pipeline/fetch/osm.py`, issue #61).
 * `dated_by_span` marks the roads of `roads/roads.json` that have no date in Itiner-e and carry the whole span of the dataset (`pipeline/roads.py`, issue #270).
 * `first_appearance_derived` and `event_date_from_ics` mark `life/first-appearances.json` (`pipeline/life.py`, issue #247).
 * `object_images_resized` marks the museum object images of `dress/img/`, scaled to 960 and 240 pixels (`pipeline/dress/harvest.py`, issue #280).
 * `fixture_cut` marks the committed test fixtures and never appears in a snapshot build.
 * `cosmic_time_derived` marks epoch times computed from the quoted Planck parameters, and `image_resized`
 * an image scaled down and re-encoded (`pipeline/cosmos.py`, issue #196).
 */
export const SOURCE_CHANGES = [
  'bce_to_astronomical', 'make_valid', 'duplicate_aggregates_dropped', 'aggregates_dissolved', 'label_points', 'rounded',
  'clipped_to_eras', 'tiled', 'simplified',
  'titles_recased', 'plate_reconstructed', 'paleo_simplified', 'occurrences_binned', 'fixture_cut', 'cosmic_time_derived', 'image_resized',
  'photo_resized', 'generalised', 'great_circle_arc', 'voyages_grouped', 'points_rounded', 'lines_rounded', 'lines_simplified', 'first_appearance_derived', 'event_date_from_ics', 'object_images_resized', 'dated_by_span', 'area_extract',
] as const;
/**
 * Cliopatria's dataset key in `provenance.dataset`. Its rows are `approximate` (D1) unless a curated
 * override cites a source in `statusSource` (design 3.3).
 */
export const CLIOPATRIA = 'cliopatria';

const record = <const P extends Record<string, unknown>, const R extends readonly string[]>(name: string, properties: P, required: R) =>
  ({ $schema: DIALECT, $id: `${BASE}${name}.schema.json`, title: name, type: 'object', additionalProperties: false, required, properties }) as const;

export const HistoricalEventSchema = record('HistoricalEvent', {
  id,
  title: langMap,
  description: langMap,
  interval,
  precisionYears: { type: 'number', exclusiveMinimum: 0 },
  uncertainty: { type: 'number', minimum: 0 },
  calendarNote: text,
  geometry: { oneOf: [point, areaRef] },
  placeId: id,
  entityIds: ids,
  personIds: ids,
  domain: { enum: DOMAINS },
  subdomain: slug,
  region: { enum: REGIONS },
  relevance: {
    type: 'object',
    required: ['score', 'signals'],
    additionalProperties: false,
    properties: {
      score: { type: 'number', minimum: 0, maximum: 1 },
      signals: {
        type: 'object',
        propertyNames: { enum: RELEVANCE_SIGNALS },
        additionalProperties: { type: 'number', minimum: 0, maximum: 1 },
        minProperties: 1,
      },
    },
  },
  minZoom: { type: 'number', minimum: 0, maximum: 24 },
  relatedIds: ids,
  sources: sourceRefs,
  mediaIds: ids,
  verification: { enum: VERIFICATION },
  /**
   * An earthquake's NOAA values (#120), in the detail shard only: chunk records omit it. `magnitude` is
   * NOAA's `eqMagnitude` as given, with no range; `deaths` is `deathsTotal`, else `deaths`. A missing value
   * leaves its key out, so `{}` means NOAA lists the quake with neither value.
   */
  earthquake: {
    type: 'object',
    additionalProperties: false,
    properties: {
      magnitude: { type: 'number' },
      deaths: { type: 'integer', minimum: 0 },
    },
  },
  photo,
  photos,
}, [
  'id', 'title', 'interval', 'precisionYears', 'geometry', 'entityIds', 'personIds', 'domain', 'region',
  'relevance', 'minZoom', 'relatedIds', 'sources', 'mediaIds', 'verification',
]);

export const HistoricalEntitySchema = record('HistoricalEntity', {
  id,
  names: langMap,
  interval,
  type: { enum: ['polity', 'culture'] },
  parentIds: ids,
  memberIds: ids,
  sources: sourceRefs,
  photo,
  photos,
}, ['id', 'names', 'interval', 'type', 'parentIds', 'memberIds', 'sources']);

export const TemporalGeometrySchema = {
  ...record('TemporalGeometry', {
    id: { type: 'string', pattern: GEO_ID_PATTERN },
    entityId: id,
    validity: interval,
    status: { enum: BORDER_STATUS },
    statusSource: sourceRef,
    /** Simplification tolerance in degrees. */
    resolution: { type: 'number', minimum: 0 },
    provenance: {
      type: 'object',
      required: ['dataset', 'version', 'rowKey'],
      additionalProperties: false,
      properties: { dataset: slug, version: text, rowKey: text },
    },
    license,
    /** One of 12 colour slots (design 3.6, INV-6). */
    colour: { type: 'integer', minimum: 0, maximum: 11 },
  }, ['id', 'entityId', 'validity', 'status', 'resolution', 'provenance', 'license', 'colour']),
  allOf: [
    {
      if: {
        properties: { provenance: { type: 'object', properties: { dataset: { const: CLIOPATRIA } } } },
        not: { required: ['statusSource'] },
      },
      then: { properties: { status: { const: 'approximate' } } },
    },
    {
      if: { properties: { status: { enum: SOURCED_BORDER_STATUS } } },
      then: { required: ['statusSource'] },
    },
  ],
} as const;

export const HistoricalPlaceSchema = record('HistoricalPlace', {
  id,
  names: langMap,
  point,
  /** Optional: many places have no inception date. */
  interval,
  placeType: slug,
  eventIds: ids,
  photo,
  photos,
}, ['id', 'names', 'point', 'placeType', 'eventIds']);

export const HistoricalPersonSchema = record('HistoricalPerson', {
  id,
  names: langMap,
  birth: datedValue,
  death: datedValue,
  birthPlaceId: id,
  deathPlaceId: id,
  /** A portrait (#291): P18 only, in the detail shard only, under the same rules as any `photo`. */
  photo,
  photos,
}, ['id', 'names']);

export const KnowledgeDomainSchema = record('KnowledgeDomain', {
  id,
  domain: { enum: DOMAINS },
  names: langMap,
  subdomains: { type: 'array', items: slug, uniqueItems: true },
}, ['id', 'domain', 'names', 'subdomains']);

export const SourceSchema = record('Source', {
  id,
  title: text,
  url,
  license,
  attribution: text,
  /** The citation the source asks for, for example a paper. Optional: most sources ask for none (issue #29). */
  citation: text,
  /** What DIORAMA changed in the data, as codes from `SOURCE_CHANGES` (design 3.4, issue #34). Optional. */
  changes: { type: 'array', items: { enum: SOURCE_CHANGES }, uniqueItems: true, minItems: 1 },
  /** Legacy free-text note in English, from before `changes` (issue #34). Still valid; builds no longer write it. */
  modified: text,
  retrieved: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' },
  /** Dataset version or snapshot ID. */
  version: text,
  /** The year "years ago" values count from (design 3.2): 1950 for radiocarbon BP, else 2000. */
  yearsAgoEpoch: { enum: [1950, 2000] },
}, ['id', 'title', 'url', 'license', 'attribution', 'retrieved', 'version']);

export const MediaAssetSchema = record('MediaAsset', {
  id,
  file: mediaPath,
  thumbnail: mediaPath,
  license,
  author: text,
  attribution: text,
  sourcePage: url,
}, ['id', 'file', 'thumbnail', 'license', 'author', 'attribution', 'sourcePage']);

export const HistoricalRelationshipSchema = record('HistoricalRelationship', {
  fromId: id,
  toId: id,
  type: { enum: RELATIONSHIP_TYPES },
  interval,
}, ['fromId', 'toId', 'type']);

/**
 * One entry of the redirect map, `redirects.json` (design 3.3, 3.5, AC-21): the merged ID `from` now lives
 * at `to`. Three rules are checked in code: no ID redirects to itself (`redirect-self`), no target is also
 * a source (`redirect-chain`), and no source appears twice (`duplicate-id`).
 */
// Declared apart from its export: the browser-safety test in schema.test.ts reads an export statement
// holding a quoted 'from' followed by a string as an import.
const redirect = record('Redirect', { from: id, to: id }, ['from', 'to']);
export const RedirectSchema = redirect;

/**
 * The macro-region grid's fixed shape (#148, design 3.7): 0.5° cells from the west edge at −180° and the
 * north edge at 90°, 720 columns by 360 rows.
 */
export const REGION_GRID = { cellDegrees: 0.5, west: -180, north: 90, columns: 720, rows: 360 } as const;

/**
 * The macro-region grid, `regions.json` (#148, design 3.5, 3.7). The envelope holds exactly one record.
 * Each cell holds the region `pipeline/fetch/regions.py` assigns to the cell centre, sea rule included.
 * `runs` has one array per row, north to south, each a flat `[regionIndex, count, ...]` run list from west
 * to east; `regionIndex` indexes `regions`, which must equal `REGIONS`. Checked in code (`region-grid`):
 * one record, run lists of even length, indices below 10, counts of at least 1, neighbouring runs with
 * different indices, and every row summing to `columns`.
 */
export const RegionGridSchema = record('RegionGrid', {
  cellDegrees: { const: REGION_GRID.cellDegrees },
  west: { const: REGION_GRID.west },
  north: { const: REGION_GRID.north },
  columns: { const: REGION_GRID.columns },
  rows: { const: REGION_GRID.rows },
  regions: { const: REGIONS },
  runs: {
    type: 'array',
    minItems: REGION_GRID.rows,
    maxItems: REGION_GRID.rows,
    items: { type: 'array', minItems: 2, items: { type: 'integer', minimum: 0, maximum: REGION_GRID.columns } },
  },
  sources: { ...ids, minItems: 1 },
}, ['cellDegrees', 'west', 'north', 'columns', 'rows', 'regions', 'runs', 'sources']);

/** Event chunk caps (design 3.7): at most 1,500 events and 300 KB gzipped per chunk. */
export const CHUNK_MAX_EVENTS = 1500;
export const CHUNK_MAX_GZ_BYTES = 300_000;

/** A closed interval-like pair with both bounds, for chunk and era bounds. `start < end` is checked in code. */
const boundedInterval = {
  type: 'object',
  required: ['start', 'end'],
  additionalProperties: false,
  properties: { start: { type: 'number' }, end: { type: 'number' } },
} as const;

/**
 * One event chunk in `events/index.json` (design 3.5, 3.7). The chunk itself is an
 * `Envelope<'HistoricalEvent'>` at `path`, relative to the data root. `era` repeats the bounds of an
 * era in `polities/index.json`; `long` marks a long-items chunk of that era. `key` is the chunk key that
 * detail shards cite.
 */
export const EventChunkIndexSchema = record('EventChunkIndex', {
  key: slug,
  interval: boundedInterval,
  long: { type: 'boolean' },
  era: boundedInterval,
  count: { type: 'integer', minimum: 1, maximum: CHUNK_MAX_EVENTS },
  gzBytes: { type: 'integer', minimum: 1, maximum: CHUNK_MAX_GZ_BYTES },
  path: { type: 'string', pattern: '^events/[a-z0-9-]+\\.json$' },
}, ['key', 'interval', 'long', 'era', 'count', 'gzBytes', 'path']);

/** Relevance bands of the density histogram: scores below 0.33, below 0.66, and from 0.66 (design 3.7). */
export const RELEVANCE_BAND_LIMITS = [0.33, 0.66] as const;

/**
 * One bucket of the density histogram (design 3.7): `[start, start + years)` in astronomical years, and
 * the event count in each relevance band, low to high.
 */
export const DensityHistogramSchema = record('DensityHistogram', {
  start: { type: 'integer' },
  years: { type: 'integer', minimum: 1 },
  counts: {
    type: 'array',
    prefixItems: [{ type: 'integer', minimum: 0 }, { type: 'integer', minimum: 0 }, { type: 'integer', minimum: 0 }],
    minItems: 3,
    maxItems: 3,
  },
}, ['start', 'years', 'counts']);

/**
 * One region's event density (#272, design "Here & meanwhile"): the buckets of the density histogram's year grid in
 * which the region has events, as `[start, years, certain, estimate]`. `certain` and `estimate` count the region's
 * events starting in `[start, start + years)` by `certaintyOf`. Empty buckets are left out, in ascending order.
 */
export const RegionDensitySchema = record('RegionDensity', {
  region: { enum: REGIONS },
  buckets: {
    type: 'array',
    items: {
      type: 'array',
      prefixItems: [
        { type: 'integer' },
        { type: 'integer', minimum: 1 },
        { type: 'integer', minimum: 0 },
        { type: 'integer', minimum: 0 },
      ],
      minItems: 4,
      maxItems: 4,
    },
  },
}, ['region', 'buckets']);

/**
 * What the bands of the sheet draw beyond the density (#272, PR 3). One record per region, in `REGIONS` order:
 * - `pins`: the region's most relevant events with a point, best first, at most `REGION_PINS` (30). The bands pin the
 *   first three that fall in the window. `t` is the event's start, `lon` and `lat` its point, `title` its label map.
 *   `precisionYears` is the date's precision, `verified` is 1 when `verification` is `reviewed` or `cross-checked`, and
 *   `certain` is 1 when `certaintyOf` says certain (a year or finer, and verified).
 * - `links`: the event pairs of two regions that the sources link (`relatedIds`) and that start within
 *   `REGION_LINK_YEARS` (25) of each other, as `[otherRegionIndex, t, certain, n]`. `t` is the later start. `certain` is 1
 *   when both events are `certain` by `certaintyOf`. `n` pairs with the same other region, `t` and `certain` are one row. A pair sits in the record of the region with the lower index, so
 *   `otherRegionIndex` is always above the record's own.
 */
export const REGION_PINS = 30;
export const REGION_LINK_YEARS = 25;
export const RegionLinksSchema = record('RegionLinks', {
  region: { enum: REGIONS },
  pins: {
    type: 'array',
    maxItems: REGION_PINS,
    items: {
      type: 'object',
      required: ['id', 't', 'lon', 'lat', 'title', 'precisionYears', 'verified', 'certain'],
      additionalProperties: false,
      properties: {
        id, t: { type: 'number' }, lon: { type: 'number' }, lat: { type: 'number' }, title: langMap,
        precisionYears: { type: 'number', exclusiveMinimum: 0 },
        verified: { type: 'integer', minimum: 0, maximum: 1 },
        certain: { type: 'integer', minimum: 0, maximum: 1 },
      },
    },
  },
  links: {
    type: 'array',
    items: {
      type: 'array',
      prefixItems: [
        { type: 'integer', minimum: 1, maximum: REGIONS.length - 1 },
        { type: 'number' },
        { type: 'integer', minimum: 0, maximum: 1 },
        { type: 'integer', minimum: 1 },
      ],
      minItems: 4,
      maxItems: 4,
    },
  },
}, ['region', 'pins', 'links']);

/** The record kinds a detail shard holds, and the schema each `record` must match. */
export const DETAIL_KINDS = ['event', 'entity', 'place', 'person'] as const;
export const DETAIL_RECORD_SCHEMAS = {
  event: HistoricalEventSchema, entity: HistoricalEntitySchema, place: HistoricalPlaceSchema, person: HistoricalPersonSchema,
} as const satisfies Record<(typeof DETAIL_KINDS)[number], unknown>;
/** A record schema without its document keywords, so it can sit inside another schema. */
const inline = <const S extends { $schema: string; $id: string; title: string }>({ $schema: _s, $id: _i, title: _t, ...rest }: S) => rest;

/** A detail's fields, before `kind` is paired with `record`. `types.ts` derives `DetailShard` from it. */
export const DetailShardFieldsSchema = record('DetailShard', {
  id,
  kind: { enum: DETAIL_KINDS },
  /** The full record, checked against the schema of `kind` below. Its `id` equals `id` (checked in code). */
  record: { type: 'object' },
  relationships: { type: 'array', items: inline(HistoricalRelationshipSchema) },
  relatedEvents: {
    type: 'array',
    items: {
      type: 'object',
      required: ['id', 'chunks'],
      additionalProperties: false,
      properties: { id, chunks: { type: 'array', items: slug, minItems: 1, uniqueItems: true } },
    },
  },
  /**
   * Optional, on entity details only (#125): the events whose point lay inside the polity's shape while
   * it held it, apart from those in `relatedEvents`. `years` are the merged `[start, end)` ranges of the
   * match: sorted, disjoint and inside the event's interval, which the build checks.
   */
  spatialEvents: {
    type: 'array',
    minItems: 1,
    items: {
      type: 'object',
      required: ['id', 'chunks', 'years'],
      additionalProperties: false,
      properties: {
        id,
        chunks: { type: 'array', items: slug, minItems: 1, uniqueItems: true },
        years: { type: 'array', items: boundedInterval, minItems: 1 },
      },
    },
  },
}, ['id', 'kind', 'record', 'relationships', 'relatedEvents']);

/**
 * One detail record in `details/<shardKey>.json` (design 3.5): the full record, its relationships, and
 * each related event with the keys of the chunks that hold it. Only an entity's detail may carry
 * `spatialEvents` (#125).
 */
export const DetailShardSchema = {
  ...DetailShardFieldsSchema,
  allOf: [
    ...DETAIL_KINDS.map((k) => ({
      if: { properties: { kind: { const: k } }, required: ['kind'] },
      then: { properties: { record: inline(DETAIL_RECORD_SCHEMAS[k]) } },
    })),
    { if: { required: ['spatialEvents'] }, then: { properties: { kind: { const: 'entity' } } } },
  ],
} as const;

/** Places archive (decision B4, design 3.5): a point PMTiles archive drawn from this zoom. */
export const PLACE_TILE_MIN_ZOOM = 11;

/**
 * Feature properties of the places archive, `places.pmtiles` (decision B4). Not an envelope kind: tiles
 * carry these properties. `n` is the English name or, without one, another label: `mul`, then the chain
 * label, then the earliest-edition label (design 3.10); a place labelled only in Italian takes that label,
 * its only edition, with `n_lang` `it`. `n_lang` is the language of `n`, present only when it is not `en`.
 * `n_it` is the Italian name, present only when the place has one.
 * `f`/`t` are the place's interval, as in the polity tiles; a place with no interval has neither and
 * matches every year. `t` needs `f`; `f < t` is checked in code.
 */
export const PlaceTilePropertiesSchema = {
  ...record('PlaceTileProperties', {
    id,
    n: text,
    n_lang: lang,
    n_it: text,
    type: slug,
    f: { type: 'number' },
    t: { type: 'number' },
  }, ['id', 'n', 'type']),
  dependentRequired: { t: ['f'] },
} as const;

/**
 * The search buckets (#150, design 3.5): `search/<bucket>.json` for `a` to `z`, `0` for a word that starts
 * with an ASCII digit, and `_` for any other first character. All are always published, an empty one with
 * `records: []`. `search.ts` folds text and picks the buckets.
 */
export const SEARCH_BUCKETS = [...'abcdefghijklmnopqrstuvwxyz', '0', '_'] as const;
/** The largest a search bucket may be, gzipped at level 9, as `CHUNK_MAX_GZ_BYTES` measures a chunk. */
export const SEARCH_MAX_GZ_BYTES = 300_000;

/**
 * One entry of the static search index, `search/<bucket>.json` (#150, design 3.5, PRD-SRC-01, SRC-02).
 * Keys are short because an entry repeats in every bucket its words start in.
 * - `id`: the published record; `k`: its kind, an index into `DETAIL_KINDS` (0 event, 1 entity, 2 place,
 *   3 person).
 * - `n`: the record's `it`, `en` and `mul` names, `mul` left out when it equals `en`; a record with none of
 *   the three keeps its one published label. `alt`: an entity's other Cliopatria row names.
 * - `f`, `t`: from and to, as in the place tiles: an event's or entity's interval, a place's when it has
 *   one, a person's birth (when known and before the death) and death. No `t` on an event, place or entity means ongoing.
 * - `p`: an event's `precisionYears`, or a person's death precision. `x`: `[lon, lat]` to fly to.
 * Checked in code: `f < t` (`interval-order`) and the range of `x` (`coordinate-range`).
 */
export const SearchEntrySchema = {
  ...record('SearchEntry', {
    id,
    k: { type: 'integer', minimum: 0, maximum: 3 },
    n: langMap,
    alt: { type: 'array', items: text, minItems: 1, uniqueItems: true },
    f: { type: 'number' },
    t: { type: 'number' },
    p: { type: 'number', exclusiveMinimum: 0 },
    x: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }], minItems: 2, maxItems: 2 },
  }, ['id', 'k', 'n']),
  allOf: [
    { if: { required: ['alt'] }, then: { properties: { k: { const: 1 } } } },
    { if: { properties: { k: { const: 3 } }, required: ['k'] }, then: { required: ['t'] } },
  ],
} as const;

/** The roles a reviewer may record (#152, design 3.3). Never a person's name. */
export const REVIEW_ROLES = ['owner', 'editor', 'subject-expert'] as const;

/**
 * One entry of the review file `data/review/reviewed.json` (#152, design 3.3, PRD-TRU-04): a build input,
 * never published. It sets `verification: "reviewed"` on the staged event `id`.
 * - `date`: the review day, `YYYY-MM-DD`; the pipeline also checks it is a real calendar date.
 * - `basis`: the https URL the reviewer checked against (checked in code, `url-not-https`).
 * - `role`: one of `REVIEW_ROLES`. The file holds no free text, so no name.
 * - `digest`: the first 16 hex characters of SHA-256 over the event's `interval`, `precisionYears` and
 *   `geometry` when it was reviewed; an event whose digest differs keeps its pipeline status (stale).
 */
export const ReviewEntrySchema = record('ReviewEntry', {
  id,
  date: { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
  basis: url,
  role: { enum: REVIEW_ROLES },
  digest: { type: 'string', pattern: '^[0-9a-f]{16}$' },
}, ['id', 'date', 'basis', 'role', 'digest']);

/**
 * The deep-time files (#252). Each is one document with its own top-level fields, not a `{ schemaVersion, kind,
 * records }` envelope, so they have their own schemas, keyed by file name: `FILE_SCHEMAS`. `validateFile` (TypeScript)
 * and `validate_file` (Python) check a document against its schema, then run the code checks of `checkFile`.
 * Years here are the file's own units (Ma, years after the Big Bang), as the files already publish them.
 */
const nat = { type: 'integer', minimum: 0 } as const;
const modelKey = { type: 'string', pattern: '^[a-z0-9]+$' } as const;
const SHA256 = '^[0-9a-f]{64}$';

/**
 * `paleo/index.json` (#200): the models, the handover age and one entry per slice, sorted by age then model.
 * Checked in code: the order, one slice per model and age, a slice's model and path, and `fromMa <= toMa`.
 */
export const PaleoIndexSchema = record('PaleoIndex', {
  schemaVersion: { const: 1 },
  kind: { const: 'PaleoIndex' },
  handoverMa: nat,
  models: {
    type: 'array',
    minItems: 1,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['fromMa', 'id', 'kind', 'name', 'sourceId', 'toMa', 'version'],
      properties: { fromMa: nat, id: modelKey, kind: text, name: text, sourceId: id, toMa: nat, version: text },
    },
  },
  slices: {
    type: 'array',
    minItems: 1,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['ageMa', 'bytes', 'model', 'path'],
      properties: { ageMa: nat, bytes: { type: 'integer', minimum: 1 }, model: modelKey, path: { type: 'string', pattern: '^paleo/[a-z0-9]+/[0-9]+\\.json$' } },
    },
  },
}, ['schemaVersion', 'kind', 'handoverMa', 'models', 'slices']);

/** A ring of a slice: closed (checked in code) and at least four positions. */
const ring = {
  type: 'array',
  minItems: 4,
  items: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }], minItems: 2, maxItems: 2 },
} as const;

/**
 * `paleo/<model>/<age>.json` (#200): one GeoJSON Feature, the model's reconstructed present-day coastlines at one age.
 * Positions are `[longitude, latitude]`; the range and the closing of each ring are checked in code.
 */
export const PaleoSliceSchema = record('PaleoSlice', {
  type: { const: 'Feature' },
  properties: {
    type: 'object',
    additionalProperties: false,
    required: ['ageMa', 'kind', 'model', 'modelName', 'modelVersion', 'sourceId'],
    properties: { ageMa: nat, caveat: { const: 'coastlines-before-400ma' }, kind: text, model: modelKey, modelName: text, modelVersion: text, sourceId: id },
  },
  geometry: {
    type: 'object',
    additionalProperties: false,
    required: ['type', 'coordinates'],
    properties: {
      type: { const: 'MultiPolygon' },
      coordinates: { type: 'array', minItems: 1, items: { type: 'array', minItems: 1, items: ring } },
    },
  },
}, ['type', 'properties', 'geometry']);

const nullableNumber = { type: ['number', 'null'] } as const;

/**
 * `cosmos/epochs.json` (#196): the epoch table of the cosmological view. A row is an epoch with its age after the
 * Big Bang; its `year` is on the one time axis (`yearOfPresent` is the present). `derivation` is null for a row
 * that is not derived. An image names the row at whose date it starts to be true to its caption.
 * Checked in code: https links, unique ids, rows in time order, and an image's `rowId`.
 */
export const CosmosEpochsSchema = record('CosmosEpochs', {
  schema: { const: 'cosmos-epochs/1' },
  yearOfPresent: { const: 2000 },
  table: text,
  paper: {
    type: 'object',
    additionalProperties: false,
    required: ['arxiv', 'authors', 'doi', 'journal', 'title'],
    properties: { arxiv: text, authors: text, doi: url, journal: text, title: text },
  },
  ageOfUniverseYears: { type: 'integer', minimum: 1 },
  rows: {
    type: 'array',
    minItems: 1,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['ageAfterBigBangYears', 'derivation', 'derived', 'id', 'labelKey', 'license', 'redshift', 'redshiftError', 'sourceId', 'uncertaintyYears', 'year'],
      properties: {
        ageAfterBigBangYears: nat,
        derivation: {
          oneOf: [
            { type: 'null' },
            {
              type: 'object',
              additionalProperties: false,
              required: ['formula', 'inputs', 'uncertainty', 'valuesFile'],
              properties: {
                formula: text,
                inputs: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['H0', 'Neff', 'Omega_m', 'Omega_r', 'Tcmb_K'],
                  properties: { H0: { type: 'number' }, Neff: { type: 'number' }, Omega_m: { type: 'number' }, Omega_r: { type: 'number' }, Tcmb_K: { type: 'number' } },
                },
                uncertainty: text,
                valuesFile: text,
              },
            },
          ],
        },
        derived: { type: 'boolean' },
        id: { type: 'string', pattern: '^cosmos:[a-z0-9-]+$' },
        labelKey: { type: 'string', pattern: '^cosmos\\.row\\.[a-z0-9-]+$' },
        license: { enum: ['CC-BY-4.0', 'CC0-1.0', 'LicenseRef-PublicDomain', 'LicenseRef-PublishedFacts'] },
        redshift: nullableNumber,
        redshiftError: nullableNumber,
        sourceId: id,
        uncertaintyYears: nat,
        year: { type: 'integer' },
      },
    },
  },
  images: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['attribution', 'bytes', 'captionKey', 'changes', 'credit', 'file', 'height', 'id', 'license', 'licenseUrl', 'retrieved', 'rowId', 'sha256', 'sourceId', 'sourceUrl', 'title', 'width'],
      properties: {
        attribution: text,
        bytes: { type: 'integer', minimum: 1 },
        captionKey: { type: 'string', pattern: '^cosmos\\.image\\.[a-z0-9-]+$' },
        changes: { type: 'array', items: { enum: SOURCE_CHANGES }, uniqueItems: true },
        credit: text,
        file: { type: 'string', pattern: '^img/[A-Za-z0-9._-]+\\.(webp|jpg)$' },
        height: { type: 'integer', minimum: 1 },
        id: { type: 'string', pattern: '^cosmos:img-[a-z0-9-]+$' },
        license: { enum: ['CC-BY-4.0', 'CC0-1.0', 'LicenseRef-PublicDomain'] },
        licenseUrl: url,
        retrieved: { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
        rowId: { type: 'string', pattern: '^cosmos:[a-z0-9-]+$' },
        sha256: { type: 'string', pattern: SHA256 },
        sourceId: id,
        sourceUrl: url,
        title: text,
        width: { type: 'integer', minimum: 1 },
      },
    },
  },
}, ['schema', 'yearOfPresent', 'table', 'paper', 'ageOfUniverseYears', 'rows', 'images']);

const cell = {
  type: 'array',
  prefixItems: [{ type: 'integer' }, { type: 'integer' }, { type: 'integer', minimum: 1 }],
  minItems: 3,
  maxItems: 3,
} as const;

/**
 * `pbdb/occurrences.json` (#202, #203): fossil occurrence counts on a hexagonal grid, by stage and paleogeography slice.
 * A stage lists a set of cells for every slice the map draws while the date is inside it; a cell is `[q, r, occurrences]`.
 * Checked in code: stages oldest first with `bAge > tAge`, slices youngest first and unique, each slice's model in `models`,
 * cells sorted and unique with a canonical id (`cell-id`), and `occurrences` equal to the sum of the cells (`count-sum`).
 */
export const FossilOccurrencesSchema = record('FossilOccurrences', {
  schemaVersion: { const: 1 },
  kind: { const: 'FossilOccurrences' },
  sourceId: id,
  licence: { const: 'CC0-1.0' },
  stageTable: { type: 'object', additionalProperties: false, required: ['sourceId', 'scale'], properties: { sourceId: id, scale: text } },
  retrieved: { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
  unit: text,
  rule: text,
  sliceRule: text,
  positions: text,
  grid: {
    type: 'object',
    additionalProperties: false,
    required: ['type', 'plane', 'widthDegreesAtEquator', 'cellSize', 'roundedTo', 'cell', 'antimeridian'],
    properties: {
      type: { const: 'hex-pointy-axial' },
      plane: text,
      widthDegreesAtEquator: { type: 'number', exclusiveMinimum: 0, maximum: 360 },
      cellSize: { type: 'number', exclusiveMinimum: 0 },
      roundedTo: { type: 'number', exclusiveMinimum: 0 },
      cell: text,
      antimeridian: text,
    },
  },
  models: {
    type: 'object',
    propertyNames: modelKey,
    additionalProperties: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'version', 'rangeMa', 'sourceId'],
      properties: { name: text, version: text, rangeMa: { type: 'array', prefixItems: [nat, nat], minItems: 2, maxItems: 2 }, sourceId: id },
    },
  },
  stages: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'name', 'bAge', 'tAge', 'slices'],
      properties: {
        id: text,
        name: text,
        bAge: { type: 'number', exclusiveMinimum: 0 },
        tAge: { type: 'number', minimum: 0 },
        slices: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['ageMa', 'model', 'occurrences', 'cells'],
            properties: { ageMa: nat, model: modelKey, occurrences: { type: 'integer', minimum: 1 }, cells: { type: 'array', minItems: 1, items: cell } },
          },
        },
      },
    },
  },
}, ['schemaVersion', 'kind', 'sourceId', 'licence', 'stageTable', 'retrieved', 'unit', 'rule', 'sliceRule', 'positions', 'grid', 'models', 'stages']);


/** The five eras a clothing cell is binned into (`pipeline/dress/eras.py`). The code check `checkDress` reads the bounds from here. */
export const DRESS_ERAS = ['before-0', '0-1000', '1000-1500', '1500-1800', '1800-on'] as const;
export const DRESS_CERTAINTY = ['artefact', 'depiction', 'reconstruction'] as const;
const DRESS_SOURCES = ['src:met-open-access', 'src:cleveland-open-access'] as const;
const DRESS_LICENCES = ['CC0-1.0', 'LicenseRef-PublicDomain'] as const;
const DRESS_LICENCE_URLS = ['https://creativecommons.org/publicdomain/zero/1.0/', 'https://creativecommons.org/publicdomain/mark/1.0/'] as const;

/**
 * `dress/<region>-<era>.json` (#280): the clothing, textile and jewellery objects of one region and era, from the Met and
 * Cleveland open-access records. `certainty` is computed from source fields (`pipeline/dress/certainty.py`). A cell with
 * fewer than 3 objects has no file. `thumb` (240 px) and `image` (960 px) are WebP files of the same folder. Checked in
 * code: items sorted by id and unique, a source, thumb and image that agree with the id, a date range inside the era
 * after its mid-point, a museum, object link host and licence that belong to the source (and a licence link that belongs to the
 * licence), `sources` equal to the sources of the items, and `eligible` at least the number of items.
 */
export const DressShardSchema = record('DressShard', {
  schemaVersion: { const: 1 },
  kind: { const: 'DressShard' },
  region: { enum: REGIONS },
  era: { enum: DRESS_ERAS },
  retrieved: { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
  sources: { type: 'array', minItems: 1, items: { enum: DRESS_SOURCES }, uniqueItems: true },
  eligible: { type: 'integer', minimum: 3 },
  items: {
    type: 'array',
    minItems: 3,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'source', 'title', 'certainty', 'kind', 'date', 'place', 'museum', 'credit', 'objectUrl', 'license', 'licenseUrl', 'thumb', 'image', 'width', 'height'],
      properties: {
        id: { type: 'string', pattern: '^(met|cleveland):[0-9]+$' },
        source: { enum: DRESS_SOURCES },
        title: text,
        certainty: { enum: DRESS_CERTAINTY },
        kind: text,
        date: {
          type: 'object',
          additionalProperties: false,
          required: ['text', 'begin', 'end'],
          properties: { text: { type: 'string' }, begin: { type: 'integer' }, end: { type: 'integer' } },
        },
        place: text,
        /** The maker, from the museum's artist field. Optional: most objects have none. */
        maker: text,
        museum: { enum: ['The Metropolitan Museum of Art', 'The Cleveland Museum of Art'] },
        credit: { type: 'string' },
        objectUrl: { type: 'string', pattern: '^https://(www\\.metmuseum\\.org/art/collection/search/[0-9]+|(www\\.)?clevelandart\\.org/art/[A-Za-z0-9._-]+)$' },
        license: { enum: DRESS_LICENCES },
        licenseUrl: { enum: DRESS_LICENCE_URLS },
        thumb: { type: 'string', pattern: '^img/(met|cleveland)-[0-9]+-240\\.webp$' },
        image: { type: 'string', pattern: '^img/(met|cleveland)-[0-9]+-960\\.webp$' },
        width: { type: 'integer', minimum: 1, maximum: 960 },
        height: { type: 'integer', minimum: 1, maximum: 960 },
        wikidata: { type: 'string', pattern: '^https://www\\.wikidata\\.org/wiki/Q[1-9][0-9]*$' },
      },
    },
  },
}, ['schemaVersion', 'kind', 'region', 'era', 'retrieved', 'sources', 'eligible', 'items']);

/** A certainty a drawn segment can have, and the reason for it (#270). `certain` with `endpoints` or `model` is refused in code (`certainty-basis`). */
export const FLOW_CERTAINTIES = ['certain', 'estimate', 'reconstruction'] as const;
/** The id of a flow: its Wikidata item, or a trade flow's direction, two places of the register and dated call at the Cape. */
const FLOW_ID = '(flow:wd:Q[1-9][0-9]*|flow:das:(out|home):pl[0-9]{3}-pl[0-9]{3}(:cape)?)';
export const FLOW_BASES = ['source', 'endpoints', 'model'] as const;
const qid = { type: 'string', pattern: '^Q[1-9][0-9]*$' } as const;
const position = { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }], minItems: 2, maxItems: 2 } as const;
const flowNames = {
  type: 'object',
  additionalProperties: false,
  required: ['en'],
  properties: { en: text, it: text },
} as const;
const flowPlace = {
  type: 'object',
  additionalProperties: false,
  required: ['qid', 'names', 'point'],
  properties: { qid, names: flowNames, point: position },
} as const;

/**
 * `flows/flows.json` (#270): movements on the map, drawn as lines whose certainty is stated. A flow has segments; a
 * segment has a line (at most 64 vertices, `[longitude, latitude]` at 0.01 degree, with a continuous longitude, so
 * an arc across the antimeridian passes 180), the years it is drawn over (`t1` null: from `t0` on, whole), its
 * `certainty` and the `basis` of it, and the `sourceId` and `ref` it comes from. A vertex's longitude may pass 180, so
 * `line[-1][0]` may differ from `to.point[0]` by 360 (the same place on another copy of the world); a flow's `from.point` and
 * `to.point` are in [-180, 180].
 * The kind `foundation` is the founding of a daughter house: `from` is the mother house, `to` and `names` the daughter.
 * The kind `trade` is a group of voyages of the Dutch East India Company between two ports. It has no `qid`. Its segment has `periods`,
 * the voyages that left in each decade; no other kind has them (`flow-periods`: present, in order, each with a voyage, and the first `t0`
 * and the last `t1` are those of the segment).
 * Checked in code: a certain segment never has the basis `endpoints` or `model` (`certainty-basis`), every
 * `sourceId` is in `sources` (`file-reference`), unique ids (`duplicate-id`), `t0` before `t1` (`interval-order`),
 * flows in time order (`file-order`), and positions in range (`coordinate-range`: a vertex in [-360, 360] and [-90, 90], an end point in [-180, 180] and [-90, 90]).
 */
export const FlowsSchema = record('Flows', {
  schemaVersion: { const: 1 },
  kind: { const: 'Flows' },
  sources: {
    type: 'array',
    minItems: 1,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'licence', 'attribution', 'url', 'retrieved'],
      properties: {
        id,
        licence: { enum: ['CC0-1.0', 'CC-BY-4.0', 'CC-BY-SA-4.0', 'LicenseRef-PublicDomain'] },
        attribution: text,
        url: text,
        retrieved: { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
      },
    },
  },
  flows: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'kind', 'names', 'segments'],
      properties: {
        id: { type: 'string', pattern: `^${FLOW_ID}$` },
        kind: { enum: ['voyage', 'route', 'migration', 'spread', 'foundation', 'trade'] },
        qid,
        names: flowNames,
        from: flowPlace,
        to: flowPlace,
        segments: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'line', 't0', 't1', 'certainty', 'basis', 'sourceId', 'ref'],
            properties: {
              id: { type: 'string', pattern: `^${FLOW_ID}#[1-9][0-9]*$` },
              line: { type: 'array', minItems: 2, maxItems: 64, items: position },
              t0: { type: 'number' },
              t1: { type: ['number', 'null'] },
              certainty: { enum: FLOW_CERTAINTIES },
              basis: { enum: FLOW_BASES },
              sourceId: id,
              /** The item in the source: a QID, or `das:` and the register's id of the first voyage of a trade flow. */
              ref: { type: 'string', pattern: '^(Q[1-9][0-9]*|das:[1-9][0-9]*)$' },
              /** A trade flow only: `[t0, t1, voyages]`, the voyages that left in each decade that has any. */
              periods: {
                type: 'array',
                minItems: 1,
                items: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'integer' } },
              },
              /** `julian` when a date of the segment is a Julian date, converted to Gregorian by the source, as on an event (design 3.2). */
              calendarNote: { const: 'julian' },
            },
          },
        },
      },
    },
  },
}, ['schemaVersion', 'kind', 'sources', 'flows']);

/**
 * Where a road section's dates come from (#270): the source's start and end (`both`), its start only (`start`) or its end only (`end`),
 * the construction period it names (`construction`), or none, so the whole span the dataset covers (`span`).
 */
export const ROAD_DATINGS = ['span', 'start', 'end', 'both', 'construction'] as const;
export const ROAD_CLASSES = ['main', 'secondary'] as const;
/** The columns of a road row, in order. The file names them so a reader of the bytes can follow, and the schema holds them fixed. */
export const ROAD_COLUMNS = ['id', 'name', 'class', 'certainty', 'dating', 't0', 't1', 'lines', 'period'] as const;

/**
 * `roads/roads.json` (#270 PR 3): the Roman road network of Itiner-e (CC BY 4.0) as a dated layer. One row per road section between
 * two places, as an array in the order of `columns` (14,000 objects with their keys would be 2 MB more than the file's cap): the
 * number of the section in Itiner-e (`road:itinere:` and its five digits is its id), its `name`, its `class`, `certainty`, `dating`,
 * `t0` and `t1` (astronomical years, `t1` after the last year it is drawn), and `lines`: one or more lines of
 * `[longitude, latitude]` at 0.001 degree, simplified to 200 m, and `period`: the construction period the source names, for example
 * "Claudius (46 CE)", as the source writes it (or null). `certainty` is the source's own grading of the course (Certain,
 * Conjectured, Hypothetical, as `certain`, `estimate`, `reconstruction`). `dating` says where `t0` and `t1` come from: `both`, `start` or
 * `end` when the dataset gives that date of the section, `construction` when it gives none but `period` holds years, and `span` when
 * nothing is usable: the road then carries the dataset's whole `span` (c. 300 BCE to 300 CE), which says it is not known to be off the
 * map in those years, not that it was built at the start of them. Roads are not voyages: they have their own file, kind and legend line.
 * Checked in code: ids unique and in order (`duplicate-id`, `file-order`), `t0` before `t1` (`interval-order`), positions in range
 * (`coordinate-range`), and a road dated by `span` carries exactly the file's `span` (`file-reference`).
 */
export const RoadsSchema = record('Roads', {
  schemaVersion: { const: 1 },
  kind: { const: 'Roads' },
  sources: {
    type: 'array',
    minItems: 1,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'licence', 'attribution', 'url', 'retrieved'],
      properties: {
        id,
        licence: { enum: ['CC0-1.0', 'CC-BY-4.0', 'CC-BY-SA-4.0', 'LicenseRef-PublicDomain'] },
        attribution: text,
        url: text,
        retrieved: { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
      },
    },
  },
  span: {
    type: 'object',
    additionalProperties: false,
    required: ['t0', 't1'],
    properties: { t0: { type: 'number' }, t1: { type: 'number' } },
  },
  columns: { const: ROAD_COLUMNS },
  roads: {
    type: 'array',
    items: {
      type: 'array',
      minItems: 9,
      maxItems: 9,
      prefixItems: [
        { type: 'integer', minimum: 0, maximum: 99999 },
        text,
        { enum: ROAD_CLASSES },
        { enum: FLOW_CERTAINTIES },
        { enum: ROAD_DATINGS },
        { type: 'number' },
        { type: 'number' },
        { type: 'array', minItems: 1, items: { type: 'array', minItems: 2, items: position } },
        { type: ['string', 'null'], minLength: 1 },
      ],
    },
  },
}, ['schemaVersion', 'kind', 'sources', 'span', 'columns', 'roads']);

/** Journey limits (#271, design section 1): a step's note, the steps of a path, and the bytes of one published file. */
export const JOURNEY_NOTE_MAX = 140;
/** The map's own limits (Web Mercator, `maxZoom`): a step's view stays inside them, so the camera can reach it as written. */
export const JOURNEY_MAX_ZOOM = 22;
export const JOURNEY_MAX_LATITUDE = 85.05;
export const JOURNEY_MAX_STEPS = 12;
export const JOURNEY_MAX_BYTES = 8192;
const JOURNEY_MAX_POLITIES = 3;
const JOURNEY_MAX_CITES = 6;
/** The licence of the path notes and titles (owner decision on #271, 2026-12-21); the records they cite keep their own. */
export const JOURNEY_LICENSE = 'CC-BY-4.0';

/** Text in the two languages a path ships in. */
const journeyText = (max: number) => ({
  type: 'object',
  additionalProperties: false,
  required: ['en', 'it'],
  properties: { en: { type: 'string', minLength: 1, maxLength: max }, it: { type: 'string', minLength: 1, maxLength: max } },
}) as const;

/**
 * `journeys/<id>.json` (#271): a guided path of at most `JOURNEY_MAX_STEPS` steps, written by a curator and reviewed like data.
 * A step moves the app to year `t` (astronomical) with a timeline window of `span` years, frames `view`, opens the event `select`
 * and highlights up to three polities. A `note` (at most `JOURNEY_NOTE_MAX` characters in each language) is optional; with
 * no note, the record's own title and date are the caption. `cites` lists record IDs and source IDs, at most six.
 * Checked in code: a step with a `note` has at least one cite (`journey-cite`). The pipeline checks the rest against the
 * published data (`pipeline/publish/journeys.py`): every ID exists, `t` falls inside the selected event's interval widened by its
 * `precisionYears`, the file name is the `id`, and the file is at most `JOURNEY_MAX_BYTES` bytes.
 */
export const JourneySchema = record('Journey', {
  schemaVersion: { const: 1 },
  kind: { const: 'Journey' },
  id: slug,
  title: journeyText(120),
  license: { const: JOURNEY_LICENSE },
  steps: {
    type: 'array',
    minItems: 1,
    maxItems: JOURNEY_MAX_STEPS,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['t', 'span', 'view', 'select'],
      properties: {
        t: { type: 'number' },
        span: { type: 'number', exclusiveMinimum: 0 },
        view: {
          type: 'object',
          additionalProperties: false,
          required: ['center', 'zoom'],
          properties: {
            center: { type: 'array', prefixItems: [{ type: 'number', minimum: -180, maximum: 180 }, { type: 'number', minimum: -JOURNEY_MAX_LATITUDE, maximum: JOURNEY_MAX_LATITUDE }], minItems: 2, maxItems: 2 },
            zoom: { type: 'number', minimum: 0, maximum: JOURNEY_MAX_ZOOM },
          },
        },
        select: id,
        polities: { type: 'array', items: id, uniqueItems: true, maxItems: JOURNEY_MAX_POLITIES },
        note: journeyText(JOURNEY_NOTE_MAX),
        cites: { type: 'array', items: id, uniqueItems: true, maxItems: JOURNEY_MAX_CITES },
      },
    },
  },
}, ['schemaVersion', 'kind', 'id', 'title', 'license', 'steps']);

/**
 * `journeys/index.json` (#271): one row per published path, sorted by `id`, that the app reads when the reader opens the
 * list. `steps` is the step count; `firstYear` and `lastYear` are the earliest and latest step year. The pipeline writes it.
 */
export const JourneyIndexSchema = record('JourneyIndex', {
  schemaVersion: { const: 1 },
  kind: { const: 'JourneyIndex' },
  journeys: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'title', 'steps', 'firstYear', 'lastYear'],
      properties: {
        id: slug,
        title: journeyText(120),
        steps: { type: 'integer', minimum: 1, maximum: JOURNEY_MAX_STEPS },
        firstYear: { type: 'number' },
        lastYear: { type: 'number' },
      },
    },
  },
}, ['schemaVersion', 'kind', 'journeys']);

const slicePoint = {
  type: 'array',
  prefixItems: [nat, { type: 'number', minimum: -180, maximum: 180 }, { type: 'number', minimum: -90, maximum: 90 }],
  minItems: 3,
  maxItems: 3,
} as const;

/**
 * `life/first-appearances.json` (#247): the phyla and classes with the stage that holds most of their first-appearance range
 * (PBDB's range, as published), the place of the oldest occurrence on each paleogeography slice the stage meets, and the
 * extinction events that fall on an ICS boundary. `stageId` and `boundaryId` name intervals of `geologic-scale.json`.
 * Checked in code: appearances oldest first and extinctions oldest first, unique IDs, each age range in order, slices youngest
 * first and unique.
 */
export const FirstAppearancesSchema = record('FirstAppearances', {
  schemaVersion: { const: 1 },
  kind: { const: 'FirstAppearances' },
  sourceId: id,
  licence: { const: 'CC0-1.0' },
  eventSourceId: id,
  stageTable: { type: 'object', additionalProperties: false, required: ['sourceId', 'scale'], properties: { sourceId: id, scale: text } },
  retrieved: { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' },
  rule: text,
  occurrenceRule: text,
  positions: text,
  eventRule: text,
  models: {
    type: 'object',
    propertyNames: modelKey,
    additionalProperties: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'version', 'rangeMa', 'sourceId'],
      properties: { name: text, version: text, rangeMa: { type: 'array', prefixItems: [nat, nat], minItems: 2, maxItems: 2 }, sourceId: id },
    },
  },
  appearances: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'name', 'rank', 'firstMaxMa', 'firstMinMa', 'stageId'],
      properties: {
        id: { type: 'string', pattern: '^txn:[1-9][0-9]*$' },
        name: text,
        rank: { enum: ['phylum', 'class'] },
        /** Present only when PBDB says whether the group has living members. */
        extant: { type: 'boolean' },
        firstMaxMa: { type: 'number', exclusiveMinimum: 0 },
        firstMinMa: { type: 'number', minimum: 0 },
        stageId: { type: 'string', pattern: '^gts:[a-z]+:[a-z0-9-]+$' },
        place: {
          type: 'object',
          additionalProperties: false,
          required: ['collection', 'rangeMa', 'slices'],
          properties: {
            collection: { type: 'string', pattern: '^[1-9][0-9]*$' },
            rangeMa: { type: 'array', prefixItems: [{ type: 'number', exclusiveMinimum: 0 }, { type: 'number', minimum: 0 }], minItems: 2, maxItems: 2 },
            slices: { type: 'array', minItems: 1, items: slicePoint },
          },
        },
      },
    },
  },
  extinctions: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'label', 'ageMa', 'boundaryId'],
      properties: {
        id: { type: 'string', pattern: WD_ID_PATTERN },
        label: { type: 'object', additionalProperties: false, required: ['en'], properties: { en: text, it: text } },
        ageMa: { type: 'number', exclusiveMinimum: 0 },
        boundaryId: { type: 'string', pattern: '^gts:[a-z]+:[a-z0-9-]+$' },
        url: url,
      },
    },
  },
}, ['schemaVersion', 'kind', 'sourceId', 'licence', 'eventSourceId', 'stageTable', 'retrieved', 'rule', 'occurrenceRule', 'positions', 'eventRule', 'models', 'appearances', 'extinctions']);

/** Every deep-time file schema, keyed by name. `PaleoSlice` is the file of one slice, `PaleoIndex` the index, `FossilOccurrences` the fossil counts. */
export const FILE_SCHEMAS = {
  PaleoIndex: PaleoIndexSchema,
  PaleoSlice: PaleoSliceSchema,
  CosmosEpochs: CosmosEpochsSchema,
  FossilOccurrences: FossilOccurrencesSchema,
  FirstAppearances: FirstAppearancesSchema,
  DressShard: DressShardSchema,
  Flows: FlowsSchema,
  Roads: RoadsSchema,
  Journey: JourneySchema,
  JourneyIndex: JourneyIndexSchema,
} as const;
export type FileName = keyof typeof FILE_SCHEMAS;

/** Every record schema, keyed by the `kind` of the envelope that carries it. */
export const RECORD_SCHEMAS = {
  HistoricalEvent: HistoricalEventSchema,
  HistoricalEntity: HistoricalEntitySchema,
  TemporalGeometry: TemporalGeometrySchema,
  HistoricalPlace: HistoricalPlaceSchema,
  HistoricalPerson: HistoricalPersonSchema,
  KnowledgeDomain: KnowledgeDomainSchema,
  Source: SourceSchema,
  MediaAsset: MediaAssetSchema,
  HistoricalRelationship: HistoricalRelationshipSchema,
  EventChunkIndex: EventChunkIndexSchema,
  DensityHistogram: DensityHistogramSchema,
  RegionDensity: RegionDensitySchema,
  RegionLinks: RegionLinksSchema,
  DetailShard: DetailShardSchema,
  Redirect: RedirectSchema,
  RegionGrid: RegionGridSchema,
  SearchEntry: SearchEntrySchema,
  ReviewEntry: ReviewEntrySchema,
} as const;
export const KINDS = [
  'HistoricalEvent', 'HistoricalEntity', 'TemporalGeometry', 'HistoricalPlace', 'HistoricalPerson',
  'KnowledgeDomain', 'Source', 'MediaAsset', 'HistoricalRelationship',
  'EventChunkIndex', 'DensityHistogram', 'RegionDensity', 'RegionLinks', 'DetailShard', 'Redirect', 'RegionGrid', 'SearchEntry',
  'ReviewEntry',
] as const satisfies readonly (keyof typeof RECORD_SCHEMAS)[];
export type Kind = (typeof KINDS)[number];

export const SCHEMA_VERSION = 1;

/** Every published file, and the review file (#152, never published): `{ schemaVersion: 1, kind, records }`. Records are checked by the schema of their kind. */
export const EnvelopeSchema = {
  $schema: DIALECT,
  $id: `${BASE}Envelope.schema.json`,
  title: 'Envelope',
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'kind', 'records'],
  properties: {
    schemaVersion: { const: SCHEMA_VERSION },
    kind: { enum: KINDS },
    records: { type: 'array', items: { type: 'object' } },
  },
} as const;
