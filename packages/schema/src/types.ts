import type { FromSchema } from 'json-schema-to-ts';
import type * as S from './schemas';

/** Types derived from the schemas, so the two cannot drift apart. */
export type HistoricalEvent = FromSchema<typeof S.HistoricalEventSchema>;
export type HistoricalEntity = FromSchema<typeof S.HistoricalEntitySchema>;
export type TemporalGeometry = FromSchema<typeof S.TemporalGeometrySchema>;
export type HistoricalPlace = FromSchema<typeof S.HistoricalPlaceSchema>;
export type HistoricalPerson = FromSchema<typeof S.HistoricalPersonSchema>;
export type KnowledgeDomain = FromSchema<typeof S.KnowledgeDomainSchema>;
export type Source = FromSchema<typeof S.SourceSchema>;
export type MediaAsset = FromSchema<typeof S.MediaAssetSchema>;
export type HistoricalRelationship = FromSchema<typeof S.HistoricalRelationshipSchema>;
export type EventChunkIndex = FromSchema<typeof S.EventChunkIndexSchema>;
export type DensityHistogram = FromSchema<typeof S.DensityHistogramSchema>;
export type RegionDensity = FromSchema<typeof S.RegionDensitySchema>;
export type RegionLinks = FromSchema<typeof S.RegionLinksSchema>;
export type Redirect = FromSchema<typeof S.RedirectSchema>;
export type RegionGrid = FromSchema<typeof S.RegionGridSchema>;
export type SearchEntry = FromSchema<typeof S.SearchEntrySchema>;
export type ReviewEntry = FromSchema<typeof S.ReviewEntrySchema>;
export type PlaceTileProperties = FromSchema<typeof S.PlaceTilePropertiesSchema>;

export type DetailKind = (typeof S.DETAIL_KINDS)[number];
/** The record a detail of each kind holds. */
export type DetailRecordOf = { [K in DetailKind]: FromSchema<(typeof S.DETAIL_RECORD_SCHEMAS)[K]> };
type DetailFields = FromSchema<typeof S.DetailShardFieldsSchema>;
/**
 * One detail record. The schema's `if`/`then` pairs `kind` with `record`, which `FromSchema` cannot narrow,
 * so this union adds the pairing. Every other field comes from the schema, and `kind` from `DETAIL_KINDS`,
 * which the schema also uses, so the type cannot drift from it.
 */
export type DetailShard = {
  [K in DetailKind]: Omit<DetailFields, 'kind' | 'record'> & { kind: K; record: DetailRecordOf[K] };
}[DetailKind];

export type RecordOf = {
  HistoricalEvent: HistoricalEvent;
  HistoricalEntity: HistoricalEntity;
  TemporalGeometry: TemporalGeometry;
  HistoricalPlace: HistoricalPlace;
  HistoricalPerson: HistoricalPerson;
  KnowledgeDomain: KnowledgeDomain;
  Source: Source;
  MediaAsset: MediaAsset;
  HistoricalRelationship: HistoricalRelationship;
  EventChunkIndex: EventChunkIndex;
  DensityHistogram: DensityHistogram;
  RegionDensity: RegionDensity;
  RegionLinks: RegionLinks;
  DetailShard: DetailShard;
  Redirect: Redirect;
  RegionGrid: RegionGrid;
  SearchEntry: SearchEntry;
  ReviewEntry: ReviewEntry;
};

/** A published file: `{ schemaVersion: 1, kind, records }`. */
export type Envelope<K extends S.Kind = S.Kind> = { schemaVersion: typeof S.SCHEMA_VERSION; kind: K; records: RecordOf[K][] };

export type Interval = HistoricalEvent['interval'];
export type LangMap = HistoricalEvent['title'];
export type SourceRef = HistoricalEvent['sources'][number];
export type Domain = (typeof S.DOMAINS)[number];
export type Region = (typeof S.REGIONS)[number];
export type Verification = (typeof S.VERIFICATION)[number];
export type BorderStatus = (typeof S.BORDER_STATUS)[number];
export type RelationshipType = (typeof S.RELATIONSHIP_TYPES)[number];
