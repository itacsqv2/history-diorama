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
