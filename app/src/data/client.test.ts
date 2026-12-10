import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngineClient, type WorkerLike } from './client';
import type { EventQuery, FromWorker, Reply, ToWorker } from './protocol';

const QUERY: EventQuery = { t: 1500, span: 200, bbox: [-180, -85, 180, 85], zoom: 0, cap: null, lang: 'en' };

class FakeWorker implements WorkerLike {
  readonly sent: ToWorker[] = [];
  terminated = false;
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  postMessage(message: ToWorker): void {
    this.sent.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  /** Delivers a message from the worker. */
  reply(message: FromWorker): void {
    this.onmessage?.(new MessageEvent('message', { data: message }));
  }
}

const reply = (seq: number, t = QUERY.t): Reply => ({
  type: 'reply',
  seq,
  query: { ...QUERY, t },
  focus: { start: t - 5, end: t + 5 },
  markers: [],
  load: { index: 'loaded', ready: true, failed: false, partial: false, neighboursSkipped: false, chunks: [] },
});

function setup() {
  const worker = new FakeWorker();
  const applied: Reply[] = [];
  const client = new EngineClient({ worker, dataRoot: '/data/', limitBytes: 1024, onReply: (r) => applied.push(r) });
  return { worker, client, applied };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EngineClient (#56): numbered queries and the stale-reply gate (design 3.7)', () => {
  it('sends init first, then numbers each query from 1', () => {
    const { worker, client } = setup();
    expect(client.query(QUERY)).toBe(1);
    expect(client.query({ ...QUERY, t: 1510 })).toBe(2);
    expect(worker.sent).toEqual([
      { type: 'init', dataRoot: '/data/', limitBytes: 1024 },
      { type: 'query', seq: 1, query: QUERY },
      { type: 'query', seq: 2, query: { ...QUERY, t: 1510 } },
    ]);
    expect(client.sent).toBe(2);
  });

  it('ignores a reply older than the last one applied', () => {
    const { worker, client, applied } = setup();
    client.query(QUERY);
    client.query(QUERY);
    worker.reply(reply(2, 1520));
    worker.reply(reply(1, 1510));
    expect(applied.map((r) => r.seq)).toEqual([2]);
    expect(client.lastApplied).toBe(2);
  });

  it('applies a reply with the same seq: a settled load answered the same query again', () => {
    const { worker, client, applied } = setup();
    client.query(QUERY);
    worker.reply(reply(1));
    worker.reply({ ...reply(1), markers: [{ id: 'wd:Q273348', lon: 14, lat: 42, hidden: 0, title: 'Italian Wars', titleLang: 'en', fallback: false }] });
    expect(applied.map((r) => r.markers.length)).toEqual([0, 1]);
  });

  it('logs an error reply for the newest query and keeps the last applied reply', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { worker, client, applied } = setup();
    client.query(QUERY);
    worker.reply(reply(1));
    client.query(QUERY);
    worker.reply({ type: 'error', seq: 2, message: 'Query zoom must be finite' });
    expect(applied.map((r) => r.seq)).toEqual([1]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Query zoom must be finite'));
  });

  it('marks the worker failed and logs when it errors, without throwing on the page', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { worker, client } = setup();
    expect(() => worker.onerror?.(new ErrorEvent('error', { message: 'boom' }))).not.toThrow();
    expect(client.workerFailed).toBe(true);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('terminates the worker on dispose, and applies nothing after it', () => {
    const { worker, client, applied } = setup();
    client.query(QUERY);
    client.dispose();
    expect(worker.terminated).toBe(true);
    worker.reply(reply(1));
    expect(applied).toEqual([]);
  });
});
