import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOOKUP_TIMEOUT_MS, lookupEvents, provideLookup, type LookupClient } from './lookup';

/** #57 PR 2: the event panel reaches the map's engine worker through this module. */

const ITEM = { id: 'wd:Q273348', chunks: ['1500-1550'] };

afterEach(() => {
  provideLookup(null);
  vi.useRealTimers();
});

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

  it('starts no timer while it waits for the map: the timeout measures the worker, in the client', async () => {
    vi.useFakeTimers();
    const pending = lookupEvents([ITEM], 'en');
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS * 3);
    const client: LookupClient = { lookup: vi.fn(async () => []) };
    provideLookup(client);
    await expect(pending).resolves.toEqual([]);
  });

  it('rejects with an AbortError when aborted while it waits, and never sends that lookup later', async () => {
    const controller = new AbortController();
    const pending = lookupEvents([ITEM], 'en', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expect(lookupEvents([ITEM], 'en', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    const client: LookupClient = { lookup: vi.fn(async () => []) };
    provideLookup(client);
    expect(client.lookup).not.toHaveBeenCalled();
  });

  it('passes the signal to the client, which owns the timeout', async () => {
    const client: LookupClient = { lookup: vi.fn(async () => []) };
    provideLookup(client);
    const { signal } = new AbortController();
    await lookupEvents([ITEM], 'en', { reload: true, signal });
    expect(client.lookup).toHaveBeenCalledWith([ITEM], 'en', { reload: true, signal });
  });
});
