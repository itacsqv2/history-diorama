import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../i18n/en.json';
import it_ from '../i18n/it.json';
import { translator, type Catalogue } from '../i18n/catalogue';
import { ANNOUNCE_MS, announcement, regionContent, sayWhenSettled, takeSentence, type Memory, type Settled, type Spoken } from './announce';

const tEn = translator(en as Catalogue, 'en');
const tIt = translator(it_ as Catalogue, 'it');
const base: Settled = { t: 1500, span: 200, projection: 'globe' };

describe('the view announcement (#206)', () => {
  it('says nothing when nothing changed', () => {
    expect(announcement(base, { ...base }, 'en', tEn)).toBeNull();
  });

  it('says the date and the resolution after a date change, in each language', () => {
    expect(announcement(base, { ...base, t: 1450 }, 'en', tEn)).toBe('Date 1450, viewing decades');
    expect(announcement(base, { ...base, t: 1450 }, 'it', tIt)).toBe('Data 1450, vista per decenni');
  });

  it('says the date and the new resolution after a window change', () => {
    expect(announcement(base, { ...base, span: 6000 }, 'en', tEn)).toBe('Date 1500s, viewing centuries');
  });

  it('says nothing for a window change inside the same resolution', () => {
    expect(announcement(base, { ...base, span: 150 }, 'en', tEn)).toBeNull();
  });

  it('says the projection after it changes, in each language', () => {
    expect(announcement(base, { ...base, projection: 'flat' }, 'en', tEn)).toBe('Map shown as a flat map');
    expect(announcement({ ...base, projection: 'flat' }, base, 'it', tIt)).toBe('Mappa mostrata come globo');
  });

  it('says both, the projection first, when both changed', () => {
    expect(announcement(base, { t: 44, span: 200, projection: 'flat' }, 'en', tEn)).toBe(
      'Map shown as a flat map. Date 44 CE, viewing decades',
    );
  });
});

describe('waiting for the view to rest (#336)', () => {
  /** What the announcer's effect does: each new date or playing state cancels the wait before and starts its own. */
  function announcer() {
    const memory: Memory = { said: base, ran: false };
    const said: string[] = [];
    let cancel: (() => void) | undefined;
    return {
      said,
      show(t: number, playing: boolean) {
        cancel?.();
        cancel = sayWhenSettled(memory, playing, () => {
          const sentence = takeSentence(memory, { ...base, t }, 'en', tEn);
          if (sentence) said.push(sentence);
        });
      },
    };
  }
  const at = (year: number) => `Date ${year}, viewing decades`;

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('says nothing while Play runs, with steps slower than the pause, and the final date once when it stops', () => {
    const a = announcer();
    // A slow frame, or the 1 s step with reduced motion.
    for (const t of [1500, 1510, 1520]) {
      a.show(t, true);
      vi.advanceTimersByTime(ANNOUNCE_MS + 400);
    }
    expect(a.said).toEqual([]);
    a.show(1520, false);
    vi.advanceTimersByTime(ANNOUNCE_MS - 1);
    expect(a.said).toEqual([]);
    vi.advanceTimersByTime(10 * ANNOUNCE_MS);
    expect(a.said).toEqual([at(1520)]);
  });

  it('speaks once for a run that ends on the date it began from, and again for a second run', () => {
    const a = announcer();
    // Play from the last date restarts one window earlier and ends on the last date.
    for (const t of [1300, 1400, 1500]) a.show(t, true);
    a.show(1500, false);
    vi.advanceTimersByTime(10 * ANNOUNCE_MS);
    expect(a.said).toEqual([at(1500)]);
    // A pause before the date has moved.
    a.show(1500, true);
    a.show(1500, false);
    vi.advanceTimersByTime(10 * ANNOUNCE_MS);
    expect(a.said).toEqual([at(1500), at(1500)]);
  });

  it('keeps the sentence for a run when the date still moves after Play stops, and says nothing more for the same date', () => {
    const a = announcer();
    a.show(1500, true);
    a.show(1500, false);
    vi.advanceTimersByTime(ANNOUNCE_MS - 1);
    a.show(1600, false);
    a.show(1500, false);
    vi.advanceTimersByTime(10 * ANNOUNCE_MS);
    expect(a.said).toEqual([at(1500)]);
    a.show(1600, false);
    a.show(1500, false);
    vi.advanceTimersByTime(10 * ANNOUNCE_MS);
    expect(a.said).toEqual([at(1500)]);
  });
});

describe('the projection after a Play run (#336)', () => {
  it('is said only when it changed', () => {
    const memory: Memory = { said: base, ran: true };
    expect(takeSentence(memory, base, 'en', tEn)).toBe('Date 1500, viewing decades');
    memory.ran = true;
    expect(takeSentence(memory, { ...base, projection: 'flat' }, 'en', tEn)).toBe('Map shown as a flat map. Date 1500, viewing decades');
  });
});

describe('an old date sentence does not come back (#342)', () => {
  it('drops the date sentence once a newer step sentence shows, while the next title loads and after leaving', () => {
    let spoken: Spoken = { text: 'Date 1500', afterStep: 1 };
    const show = (stepText: string | null, seq: number) => {
      const { shown, keep } = regionContent(spoken, stepText, seq);
      spoken = keep;
      return shown;
    };
    // The next step's title loads: the region has not changed, so nothing is said.
    expect(show(null, 1)).toBe('Date 1500');
    expect(show('Step 2', 2)).toBe('Step 2');
    expect(show(null, 2)).toBe('');
    expect(show('Step 3', 3)).toBe('Step 3');
    expect(show(null, 0)).toBe('');
  });

  it('keeps a date sentence said after the step, and changes nothing while it shows', () => {
    const spoken: Spoken = { text: 'Date 1600', afterStep: 2 };
    const { shown, keep } = regionContent(spoken, 'Step 2', 2);
    expect(shown).toBe('Date 1600');
    expect(keep).toBe(spoken);
  });
});
