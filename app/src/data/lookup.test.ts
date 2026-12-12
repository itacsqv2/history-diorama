import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LOOKUP_TIMEOUT_MS,
  LookupTimeoutError,
  MAP_WAIT_MS,
  MapUnavailableError,
  NO_MAP,
  lookupEvents,
  mapUnavailable,
  provideLookup,
  withdrawLookup,
  type LookupClient,
} from './lookup';

/** #57 PR 2: the event panel reaches the map's engine worker through this module. */

const ITEM = { id: 'wd:Q273348', chunks: ['1500-1550'] };
const NONE = { events: [], more: 0 };

afterEach(() => {
  provideLookup(null);
  vi.useRealTimers();
});

describe('lookupEvents', () => {
  it('asks the provided client', async () => {
    const client: LookupClient = { lookup: vi.fn(async () => NONE) };
    provideLookup(client);
    await expect(lookupEvents([ITEM], 'it', { reload: true })).resolves.toEqual([]);
    expect(client.lookup).toHaveBeenCalledWith([ITEM], 'it', { reload: true });
  });

  it('waits for a client when the map has not started the worker yet', async () => {
    const pending = lookupEvents([ITEM], 'en');
    const client: LookupClient = { lookup: vi.fn(async () => NONE) };
    await Promise.resolve();
    expect(client.lookup).not.toHaveBeenCalled();
    provideLookup(client);
    await expect(pending).resolves.toEqual([]);
    expect(client.lookup).toHaveBeenCalledOnce();
  });

  it('waits again after the map withdrew its client', async () => {
    const old: LookupClient = { lookup: vi.fn(async () => NONE) };
    provideLookup(old);
    provideLookup(null);
    const pending = lookupEvents([ITEM], 'en');
    const fresh: LookupClient = { lookup: vi.fn(async () => NONE) };
    provideLookup(fresh);
    await pending;
    expect(old.lookup).not.toHaveBeenCalled();
    expect(fresh.lookup).toHaveBeenCalledOnce();
  });

  it(`gives up waiting for the map after ${MAP_WAIT_MS} ms, leaves the queue, and is never sent later`, async () => {
    vi.useFakeTimers();
    const pending = lookupEvents([ITEM], 'en');
    const settled = vi.fn();
    pending.catch(settled);
    await vi.advanceTimersByTimeAsync(MAP_WAIT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).rejects.toBeInstanceOf(LookupTimeoutError);
    const client: LookupClient = { lookup: vi.fn(async () => NONE) };
    provideLookup(client);
    expect(client.lookup).not.toHaveBeenCalled();
  });

  it('stops the backstop once a client arrives: the client then owns the 10 s worker timer', async () => {
    vi.useFakeTimers();
    const pending = lookupEvents([ITEM], 'en');
    provideLookup({ lookup: async () => NONE });
    await expect(pending).resolves.toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(LOOKUP_TIMEOUT_MS).toBeLessThan(MAP_WAIT_MS);
  });

  it('rejects at once while the map cannot start, waiting lookups included, and waits again after its Retry', async () => {
    const queued = lookupEvents([ITEM], 'en');
    mapUnavailable(true);
    await expect(queued).rejects.toBeInstanceOf(MapUnavailableError);
    await expect(lookupEvents([ITEM], 'en')).rejects.toBeInstanceOf(MapUnavailableError);
    mapUnavailable(false); // Retry: the map loads again
    const waiting = lookupEvents([ITEM], 'en');
    const client: LookupClient = { lookup: vi.fn(async () => NONE) };
    provideLookup(client);
    await expect(waiting).resolves.toEqual([]);
    // The map's own client stays when MapArea says the map can start.
    mapUnavailable(false);
    await lookupEvents([ITEM], 'en');
    expect(client.lookup).toHaveBeenCalledTimes(2);
  });

  it('lets the map withdraw only its own client', async () => {
    const old: LookupClient = { lookup: vi.fn(async () => NONE) };
    provideLookup(old);
    mapUnavailable(true); // the map stopped: NO_MAP replaces the old client
    withdrawLookup(old); // its cleanup runs after: NO_MAP stays
    expect(NO_MAP).toBeDefined();
    await expect(lookupEvents([ITEM], 'en')).rejects.toBeInstanceOf(MapUnavailableError);
    expect(old.lookup).not.toHaveBeenCalled();
  });

  it('rejects with an AbortError when aborted while it waits, and never sends that lookup later', async () => {
    const controller = new AbortController();
    const pending = lookupEvents([ITEM], 'en', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expect(lookupEvents([ITEM], 'en', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    const client: LookupClient = { lookup: vi.fn(async () => NONE) };
    provideLookup(client);
    expect(client.lookup).not.toHaveBeenCalled();
  });

  it('passes the signal to the client, which owns the timeout', async () => {
    const client: LookupClient = { lookup: vi.fn(async () => NONE) };
    provideLookup(client);
    const { signal } = new AbortController();
    await lookupEvents([ITEM], 'en', { reload: true, signal });
    expect(client.lookup).toHaveBeenCalledWith([ITEM], 'en', { reload: true, signal });
  });
});
