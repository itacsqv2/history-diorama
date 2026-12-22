import { describe, expect, it, vi } from 'vitest';
import { catalogues, markup } from './testing';
import { PanelBoundary, PanelFailure, lazyPanel, retryableLazy } from './lazyPanel';

/**
 * #270 PR 3 review H2: a failed lazy chunk shows a note with Retry in the panel's place and never unmounts the page. React runs error
 * boundaries only in the browser (`app/e2e/roads.spec.ts` blocks the chunk and checks the shell stays); these tests pin the rules.
 */

describe('a retryable lazy import', () => {
  it('imports once while it works, and again after a reset', async () => {
    const load = vi.fn(() => Promise.resolve({ default: () => null }));
    const loader = retryableLazy(load);
    const first = loader.component();
    expect(loader.component()).toBe(first);
    expect(load).not.toHaveBeenCalled(); // nothing starts until React renders it
    loader.reset();
    expect(loader.component()).not.toBe(first);
  });

  it('takes a fresh import after a rejected one, since React keeps a rejected lazy for good', async () => {
    const load = vi.fn<() => Promise<{ default: () => null }>>().mockRejectedValueOnce(new Error('chunk gone')).mockResolvedValue({ default: () => null });
    const loader = retryableLazy(load);
    const dead = loader.component() as unknown as { _payload: { _result: unknown }; _init(p: unknown): unknown };
    await expect(Promise.resolve().then(() => dead._init(dead._payload))).rejects.toBeDefined(); // starts the import: suspends on the promise
    await new Promise((r) => setTimeout(r, 0));
    expect(() => dead._init(dead._payload)).toThrow('chunk gone'); // and now throws the error for good
    loader.reset();
    const fresh = loader.component() as unknown as typeof dead;
    expect(fresh).not.toBe(dead);
    expect(() => fresh._init(fresh._payload)).toThrow(); // suspends on the new import
    await new Promise((r) => setTimeout(r, 0));
    expect(() => fresh._init(fresh._payload)).not.toThrow();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('the panel boundary', () => {
  it('fails on an error and shows what it was given in place of the panel', () => {
    expect(PanelBoundary.getDerivedStateFromError()).toEqual({ failed: true });
    const [bad, good] = ['failed', 'panel'];
    const ok = markup('en', <PanelBoundary fallback={<p>{bad}</p>}><p>{good}</p></PanelBoundary>);
    expect(ok).toBe('<p>panel</p>');
  });

  for (const lang of ['en', 'it'] as const) {
    it(`says it in ${lang}, with a Retry button`, () => {
      const html = markup(lang, <PanelFailure onRetry={() => {}} />);
      expect(html).toContain(`data-testid="lazy-failed"`);
      expect(html).toContain((catalogues[lang] as Record<string, string>)['panel.lazyFailed']);
      expect(html).toMatch(/<button[^>]*data-testid="lazy-retry"[^>]*>Retry<\/button>|<button[^>]*data-testid="lazy-retry"[^>]*>Riprova<\/button>/);
    });
  }

  it('does not import the chunk before it renders', () => {
    const load = vi.fn(() => new Promise<never>(() => {}));
    lazyPanel(load);
    expect(load).not.toHaveBeenCalled();
  });
});
