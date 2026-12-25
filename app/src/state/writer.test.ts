import { describe, expect, it } from 'vitest';
import { withTimeKeys } from '../timeline/url';
import { changesOnly, createHashWriter, URL_WRITE_INTERVAL_MS } from './writer';

/** A fake clock and URL: timers run only when the test advances time. */
function harness(start = '#lang=en', complete?: (before: string, after: string) => string, modes?: string[]) {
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
  }, URL_WRITE_INTERVAL_MS, complete, modes);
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
    h.edit('#t=1500&lang=it'); // the language switch writes `lang` itself
    h.writer.replaced('#t=1500', '#t=1500&lang=it');
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.hash()).toBe('#t=1500&lang=it&z=4');
  });

  it('drops queued keys that a hand edit sets, so the edit is not undone (review minor 4)', () => {
    const h = harness('#t=1500&c=1,2');
    h.writer.set({ t: '1450', c: '3,4' });
    h.edit('#t=1600&z=4');
    h.writer.forget('#t=1600&z=4');
    h.advance(URL_WRITE_INTERVAL_MS);
    // `t` was edited and stays; `c` was not in the edit, so the queued move still lands.
    expect(h.hash()).toBe('#t=1600&z=4&c=3,4');
    h.writer.forget('#t=1');
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.writes).toHaveLength(1);
  });

  it("never writes over a reader's edit whose hashchange has not run yet (#57, AC-25 watch item)", () => {
    // `location.hash = …` changes the URL at once; `hashchange` is a task, and a busy page can run the timer first.
    const h = harness('#t=1506&lang=en&sel=wd:Q12512%23P571&c=1,2');
    h.writer.set({ sel: 'wd:Q12512%23P571', c: '3,4' });
    h.edit('#t=1506&lang=en&sel=wd:Q244952%23P571');
    h.advance(URL_WRITE_INTERVAL_MS);
    // The pasted `sel` stays; `c` was not in the paste, so the queued move still lands, as with the event first.
    expect(h.hash()).toBe('#t=1506&lang=en&sel=wd:Q244952%23P571&c=3,4');
    // The late `hashchange` then changes nothing, and the view's next values are written as usual.
    h.writer.forget(h.hash());
    h.writer.set({ sel: 'wd:Q244952%23P571', t: '1507' });
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.hash()).toBe('#t=1507&lang=en&sel=wd:Q244952%23P571&c=3,4');
  });

  it('gives the same hash whether the hashchange of the edit runs before the timer or after it', () => {
    const run = (eventFirst: boolean) => {
      const h = harness('#t=1500&p=globe&c=1,2');
      h.writer.set({ t: '1450', p: 'flat', c: '3,4' });
      h.edit('#t=1600&p=globe');
      if (eventFirst) h.writer.forget('#t=1600&p=globe');
      h.advance(URL_WRITE_INTERVAL_MS);
      if (!eventFirst) h.writer.forget(h.hash());
      return h.hash();
    };
    expect(run(false)).toBe(run(true));
    expect(run(false)).toBe('#t=1600&p=globe&c=3,4');
  });

  it('does not put back a key the reader added and then removed, whichever runs first, the hashchange or the timer', () => {
    for (const eventFirst of [true, false]) {
      const h = harness('#t=1500');
      h.writer.replaced('#t=1500', '#t=1500');
      h.edit('#t=1500&l=verified');
      h.writer.forget('#t=1500&l=verified');
      h.writer.set({ l: 'verified' }); // the view repeats the value it read
      h.edit('#t=1500');
      if (eventFirst) h.writer.forget('#t=1500');
      h.advance(URL_WRITE_INTERVAL_MS);
      expect(h.hash(), `eventFirst ${eventFirst}`).toBe('#t=1500');
      expect(h.writes).toEqual([]);
    }
  });

  it('does not turn a mode on again when the reader removes its key with a change of it queued, whichever runs first (#158)', () => {
    for (const eventFirst of [true, false]) {
      const h = harness('#t=1500&c=1,2&cmp=1,2,3', undefined, ['cmp']);
      h.writer.replaced('#t=1500&c=1,2&cmp=1,2,3', '#t=1500&c=1,2&cmp=1,2,3');
      h.writer.set({ cmp: '1.5,2,3', c: '3,4' }); // both maps moved
      h.edit('#t=1500');
      if (eventFirst) {
        h.writer.forget('#t=1500');
        h.writer.set({ cmp: null }); // the view closes the comparison
      }
      h.advance(URL_WRITE_INTERVAL_MS);
      // `c` is no mode: the queued move still lands, as for any edit that leaves it out.
      expect(h.hash(), `eventFirst ${eventFirst}`).toBe('#t=1500&c=3,4');
    }
  });

  it('drops a move queued after the timer saw the removal and before the hashchange did (#158)', () => {
    const h = harness('#t=1500&cmp=1,2,3', undefined, ['cmp']);
    h.writer.set({ cmp: '1.5,2,3' });
    h.edit('#t=1500');
    h.advance(URL_WRITE_INTERVAL_MS);
    h.writer.set({ cmp: '1.6,2,3' }); // the right map is still there and moves on
    h.writer.forget('#t=1500');
    h.writer.set({ cmp: null });
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.hash()).toBe('#t=1500');
  });

  it('writes a mode the view has just turned on, though an edit does not hold it yet (#158)', () => {
    const h = harness('#t=1500', undefined, ['cmp']);
    h.writer.set({ cmp: '1,2,3' });
    h.edit('#t=1600');
    h.writer.forget('#t=1600');
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.hash()).toBe('#t=1600&cmp=1,2,3');
  });

  it('keeps writing after its own writes and after another writer (`lang`)', () => {
    const h = harness('#t=1500&lang=en');
    h.writer.set({ t: '1450' });
    h.advance(URL_WRITE_INTERVAL_MS);
    h.writer.set({ t: '1440' });
    h.edit('#t=1450&lang=it');
    h.writer.replaced('#t=1450&lang=en', '#t=1450&lang=it');
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.hash()).toBe('#t=1440&lang=it');
    expect(h.writes).toHaveLength(2);
  });

  it('still sees a pending paste after a language switch writes over it (review minor 1)', () => {
    const h = harness('#lang=en&sel=a');
    h.writer.replaced('#lang=en&sel=a', '#lang=en&sel=a'); // seeded, as the page does
    h.writer.set({ sel: 'a' });
    h.edit('#lang=en&sel=b'); // the paste; its hashchange is still queued
    h.edit('#lang=it&sel=b'); // the language switch lands, built on the pasted hash
    h.writer.replaced('#lang=en&sel=b', '#lang=it&sel=b');
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.hash()).toBe('#lang=it&sel=b');
  });

  it('sees a paste made before its first change, once seeded with the hash the page opened with (review minor 2)', () => {
    const h = harness('#t=1500&sel=a');
    h.writer.replaced('#t=1500&sel=a', '#t=1500&sel=a');
    h.edit('#t=1500&sel=b'); // the paste lands before the view queues anything
    h.writer.set({ sel: 'a' });
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.hash()).toBe('#t=1500&sel=b');
  });

  it('does not write when nothing changes', () => {
    const h = harness('#lang=en&&');
    h.writer.set({ sel: null });
    h.writer.set({ lang: 'en' });
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.writes).toEqual([]);
  });
});

describe('writing a key only when its value changes (review important 1)', () => {
  it('writes a return to the value the page opened with', () => {
    const written: string[] = [];
    const write = changesOnly('globe', (p) => written.push(p));
    write('globe'); // the first run of the effect: what the link already says
    write('flat');
    write('globe');
    expect(written).toEqual(['flat', 'globe']);
  });

  it('writes nothing for a repeated value, as when React runs an effect twice', () => {
    const written: string[] = [];
    const write = changesOnly('flat', (p) => written.push(p));
    write('flat');
    write('flat');
    write('globe');
    write('globe');
    expect(written).toEqual(['globe']);
  });
});

describe('a link to a view carries its date (#330)', () => {
  it('adds t and s in the same write as the first view key, and keeps a later date', () => {
    const h = harness('#lang=en', withTimeKeys);
    h.writer.set({ c: '1,2', z: '3' });
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.writes).toEqual([{ at: 150, hash: '#lang=en&c=1,2&z=3&t=2024.997268&s=200' }]);
    h.writer.set({ t: '1450', c: '3,4' });
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.hash()).toBe('#lang=en&c=3,4&z=3&t=1450&s=200');
  });

  it('leaves an untouched page alone', () => {
    const h = harness('#lang=en', withTimeKeys);
    h.writer.set({ sel: null });
    h.advance(URL_WRITE_INTERVAL_MS);
    expect(h.writes).toEqual([]);
  });
});
