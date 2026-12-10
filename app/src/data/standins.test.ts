import { checkChunk, checkChunkIndex } from '@diorama/engine';
import { describe, expect, it } from 'vitest';
import { STANDINS } from './standins';

describe('stand-in event chunks (app/e2e/fixtures/events, written by python -m pipeline.standins)', () => {
  it('meet the #48 contract the chunk loader checks', () => {
    const index = checkChunkIndex(STANDINS['events/index.json']);
    expect(index.length).toBe(8);
    for (const entry of index) {
      const events = checkChunk(STANDINS[entry.path], entry);
      expect(events.length).toBe(entry.count);
    }
    expect(Object.keys(STANDINS).length).toBe(index.length + 1);
  });
});
