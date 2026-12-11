import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOOKUP_TIMEOUT_MS, LookupTimeoutError, lookupEvents, provideLookup, type LookupClient } from './lookup';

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

  it(`fails closed when the worker has not answered within ${LOOKUP_TIMEOUT_MS} ms`, async () => {
    vi.useFakeTimers();
    provideLookup({ lookup: () => new Promise(() => {}) });
    const pending = lookupEvents([ITEM], 'en');
    const settled = vi.fn();
    pending.catch(settled);
    await vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).rejects.toBeInstanceOf(LookupTimeoutError);
  });

  it('fails closed when the map never provides a client, and an answer in time clears the timer', async () => {
    vi.useFakeTimers();
    const orphan = lookupEvents([ITEM], 'en');
    orphan.catch(() => {});
    await vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS);
    await expect(orphan).rejects.toBeInstanceOf(LookupTimeoutError);
    const client: LookupClient = { lookup: vi.fn(async () => []) };
    provideLookup(client);
    await expect(lookupEvents([ITEM], 'en')).resolves.toEqual([]);
    expect(client.lookup).toHaveBeenCalledOnce(); // the timed-out lookup was not sent
    expect(vi.getTimerCount()).toBe(0);
  });
});
