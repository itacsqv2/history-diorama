import { afterEach, describe, expect, it, vi } from 'vitest';
import { lookupEvents, provideLookup, type LookupClient } from './lookup';

/** #57 PR 2: the event panel reaches the map's engine worker through this module. */

const ITEM = { id: 'wd:Q273348', chunks: ['1500-1550'] };

afterEach(() => provideLookup(null));

describe('lookupEvents', () => {
  it('asks the provided client', async () => {
    const client: LookupClient = { lookup: vi.fn(async () => []) };
    provideLookup(client);
    await expect(lookupEvents([ITEM], 'it', { reload: true })).resolves.toEqual([]);
    expect(client.lookup).toHaveBeenCalledWith([ITEM], 'it', { reload: true });
  });

  it('waits for a client when the map has not started the worker yet', async () => {
    const pending = lookupEvents([ITEM], 'en');
    const client: LookupClient = { lookup: vi.fn(async () => []) };
    await Promise.resolve();
    expect(client.lookup).not.toHaveBeenCalled();
    provideLookup(client);
    await expect(pending).resolves.toEqual([]);
    expect(client.lookup).toHaveBeenCalledOnce();
  });

  it('waits again after the map withdrew its client', async () => {
    const old: LookupClient = { lookup: vi.fn(async () => []) };
    provideLookup(old);
    provideLookup(null);
    const pending = lookupEvents([ITEM], 'en');
    const fresh: LookupClient = { lookup: vi.fn(async () => []) };
    provideLookup(fresh);
    await pending;
    expect(old.lookup).not.toHaveBeenCalled();
    expect(fresh.lookup).toHaveBeenCalledOnce();
  });
});
