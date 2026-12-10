/**
 * Shared data records and identifiers (design 3.3). This entry is browser-safe: no validator, and no
 * hashing beyond the small synchronous SHA-256 behind `shardKey`.
 * Validation lives in `@diorama/schema/validate`, which the app does not import.
 */
export * from './schemas';
export type * from './types';
export * from './ids';
export * from './intervals';
export * from './text';
export * from './shard';
