/**
 * Shared data records and identifiers (design 3.3). This entry is browser-safe: no validator, no hashing.
 * Validation lives in `@diorama/schema/validate`, which the app does not import.
 */
export * from './schemas';
export type * from './types';
export * from './ids';
export * from './intervals';
export * from './text';
