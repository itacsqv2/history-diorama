import { afterEach, describe, expect, it, vi } from 'vitest';
import { catalogues, markup } from '../panels/testing';
import GuideDialog from './GuideDialog';
import { GuideHint } from './GuideHint';
import { clock, dismissHint, GUIDE_BASE, GUIDE_SECONDS, HINT_KEY, hintDismissed } from './guide';

/** The video guide: the hint's memory, the dialog's video and captions. The browser behaviour is in `app/e2e/guide.spec.ts`. */

function memory(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as Storage;
}
const broken = { getItem: () => { throw new Error('SecurityError'); }, setItem: () => { throw new Error('QuotaExceededError'); } } as unknown as Storage;

describe('the first-visit hint', () => {
  it('shows until it is dismissed, and remembers the dismissal', () => {
    const s = memory();
    expect(hintDismissed(s)).toBe(false);
    dismissHint(s);
    expect(s.getItem(HINT_KEY)).toBe('dismissed');
    expect(hintDismissed(s)).toBe(true);
  });

  it('shows, and never throws, when storage is off, full or missing', () => {
    expect(hintDismissed(broken)).toBe(false);
    expect(() => dismissHint(broken)).not.toThrow();
    expect(hintDismissed(null)).toBe(false);
  });

  it('says how long the guide is, in each language', () => {
    expect(clock(90)).toBe('1:30');
    expect(clock(65.4)).toBe('1:05');
    expect(markup('it', <GuideHint onOpen={() => {}} onDismiss={() => {}} />)).toContain(`Prima volta? Guarda la guida (${clock(GUIDE_SECONDS)})`);
    const html = markup('en', <GuideHint onOpen={() => {}} onDismiss={() => {}} />);
    expect(html).toContain(`First time? Watch the guide (${clock(GUIDE_SECONDS)})`);
    expect(html).toContain(`aria-label="${catalogues.en['guide.hintDismiss']}"`);
  });
});

describe('the guide dialog', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('plays the video from R2 with both caption tracks, the interface language on', () => {
    for (const lang of ['en', 'it'] as const) {
      const html = markup(lang, <GuideDialog onClose={() => {}} />);
      expect(html).toContain(`poster="${GUIDE_BASE}poster.webp"`);
      expect(html).toContain(`<source src="${GUIDE_BASE}guide.webm" type="video/webm"/>`);
      expect(html).toMatch(/<video[^>]* controls=""/);
      expect(html).toMatch(/<video[^>]* muted=""/);
      expect(html).toContain('preload="metadata"');
      const tracks = [...html.matchAll(/<track [^>]*\/>/g)].map((m) => m[0]);
      expect(tracks).toHaveLength(2);
      const on = tracks.filter((t) => t.includes('default=""'));
      expect(on).toHaveLength(1);
      expect(on[0]).toContain(`srcLang="${lang}"`);
      expect(on[0]).toContain(`src="${GUIDE_BASE}guide.${lang}.vtt"`);
      expect(html).toContain(catalogues[lang]['guide.title']);
    }
  });

  it('plays by itself, unless the reader asks for reduced motion', () => {
    expect(markup('en', <GuideDialog onClose={() => {}} />)).toMatch(/<video[^>]* autoPlay=""/);
    vi.stubGlobal('window', { matchMedia: (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' }) });
    expect(markup('en', <GuideDialog onClose={() => {}} />)).not.toMatch(/autoPlay/);
  });
});
