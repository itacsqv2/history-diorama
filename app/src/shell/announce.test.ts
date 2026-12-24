import { describe, expect, it, vi } from 'vitest';
import en from '../i18n/en.json';
import it_ from '../i18n/it.json';
import { translator, type Catalogue } from '../i18n/catalogue';
import { ANNOUNCE_MS, announcement, sayWhenSettled, type Settled } from './announce';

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
    const said: number[] = [];
    let cancel: (() => void) | undefined;
    return {
      said,
      show(t: number, playing: boolean) {
        cancel?.();
        cancel = sayWhenSettled(playing, () => said.push(t));
      },
    };
  }

  it('says nothing while Play runs, with steps slower than the pause, and the final date once when it stops', () => {
    vi.useFakeTimers();
    try {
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
      expect(a.said).toEqual([1520]);
    } finally {
      vi.useRealTimers();
    }
  });
});
