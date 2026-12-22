/**
 * Shared data records and identifiers (design 3.3). This entry is browser-safe: no schema validator, and no
 * hashing beyond the small synchronous SHA-256 behind `shardKey`.
 * Schema validation lives in `@diorama/schema/validate`, which the app does not import: it uses ajv's runtime
 * compile (`new Function`), which the CSP forbids. The code checks (`checks.ts`) need no compile, so they are here.
 */
export * from './schemas';
export type * from './types';
export * from './ids';
export * from './intervals';
export * from './text';
export * from './labels';
export * from './shard';
export * from './checks';
export * from './certainty';
export * from './regionGrid';
export * from './search';
