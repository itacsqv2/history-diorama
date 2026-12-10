import { describe, expect, it } from 'vitest';
import { createHashWriter, URL_WRITE_INTERVAL_MS } from './writer';

/** A fake clock and URL: timers run only when the test advances time. */
function harness(start = '#lang=en') {
  let now = 0;
  let hash = start;
  const timers: { at: number; run: () => void }[] = [];
  const writes: { at: number; hash: string }[] = [];
  const writer = createHashWriter({
    read: () => hash,
    write: (h) => {
      hash = h;
      writes.push({ at: now, hash: h });
    },
    setTimer: (run, ms) => timers.push({ at: now + ms, run }),
  });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      if (!timers.length || timers[0].at > end) break;
      const next = timers.shift()!;
      now = next.at;
      next.run();
    }
    now = end;
  };
  return { writer, advance, writes, edit: (h: string) => (hash = h), hash: () => hash };
}

describe('the URL writer (design 3.8: replaceState, at most once per 150 ms)', () => {
  it('writes the latest value of each key once the interval has passed', () => {
    const h = harness();
    h.writer.set({ t: '1450' });
    h.writer.set({ c: '1,2', z: '3' });
    h.writer.set({ t: '1460' });
    h.advance(URL_WRITE_INTERVAL_MS - 1);
    expect(h.writes).toEqual([]);
    h.advance(1);
    expect(h.writes).toEqual([{ at: 150, hash: '#lang=en&t=1460&c=1,2&z=3' }]);
  });

  it('never writes twice within 150 ms during a continuous change, and keeps up with it', () => {
    const h = harness();
    for (let ms = 0; ms < 1000; ms += 16) {
      h.writer.set({ z: String(ms) });
      h.advance(16);
    }
    h.advance(URL_WRITE_INTERVAL_MS);
    const gaps = h.writes.slice(1).map((w, i) => w.at - h.writes[i].at);
    expect(h.writes.length).toBeGreaterThan(4);
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(URL_WRITE_INTERVAL_MS);
    expect(h.hash()).toBe('#lang=en&z=992');
  });

  it('merges into the hash as it is at write time, so other keys stay', () => {
    const h = harness('#t=1500');
    h.writer.set({ z: '4' });
    h.edit('#t=1500&lang=it');
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.hash()).toBe('#t=1500&lang=it&z=4');
  });

  it('does not write when nothing changes', () => {
    const h = harness('#lang=en&&');
    h.writer.set({ sel: null });
    h.writer.set({ lang: 'en' });
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.writes).toEqual([]);
  });
});
