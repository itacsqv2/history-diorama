import { describe, expect, it, vi } from 'vitest';
import { LoadAnnouncerView, LoadMarkView, LoadStateView } from './LoadState';
import { catalogues, markup } from './testing';

/**
 * #59: what the panel says about the events of the focus window (design 2). The browser part, Retry and
 * focus, is in `app/e2e/event-failures.spec.ts`.
 */
describe('the events load state in the panel', () => {
  for (const lang of ['en', 'it'] as const) {
    const t = catalogues[lang];

    it(`shows the load notice with Retry on a failure, never the empty text (${lang}, AC-24)`, () => {
      const html = markup(lang, <LoadStateView status="failed" onRetry={vi.fn()} />);
      expect(html).toContain(`<p>${t['events.failed']}</p>`);
      expect(html).toContain(`data-testid="events-notice-retry">${t['events.retry']}</button>`);
      expect(html).not.toContain(t['events.empty']);
    });

    it(`shows the empty-data text only when the data loaded and nothing matches (${lang})`, () => {
      const html = markup(lang, <LoadStateView status="empty" onRetry={vi.fn()} />);
      expect(html).toContain(`data-testid="events-empty">${t['events.empty']}</p>`);
      expect(html).not.toContain('events-notice-retry');
    });

    it(`says partial when the cache dropped events (${lang}, AC-28)`, () => {
      const html = markup(lang, <LoadStateView status="partial" onRetry={vi.fn()} />);
      expect(html).toContain(`data-testid="events-partial">${t['events.partial']}</p>`);
      expect(html).not.toContain(t['events.empty']);
    });
  }

  it('has the texts of design 2 in English, and Italian ones of its own', () => {
    expect(catalogues.en['events.failed']).toBe('Some data could not be loaded.');
    expect(catalogues.en['events.retry']).toBe('Retry');
    expect(catalogues.en['events.empty']).toBe('No recorded events in this window. That is a gap in the data, not proof that nothing happened.');
    expect(catalogues.en['events.partial']).toMatch(/^Partial/);
    expect(catalogues.it['events.failed']).toBe('Non è stato possibile caricare alcuni dati.');
    expect(catalogues.it['events.retry']).toBe('Riprova');
    expect(catalogues.it['events.partial']).toMatch(/^Parziale/);
  });

  for (const status of ['none', 'loading', 'shown'] as const) {
    it(`says nothing while ${status}`, () => {
      expect(markup('en', <LoadStateView status={status} onRetry={vi.fn()} />)).toBe('<div><div data-testid="events-notice-message"></div></div>');
      expect(markup('en', <LoadMarkView status={status} />)).toBe('');
      expect(markup('en', <LoadAnnouncerView status={status} />)).toBe('<div role="status" aria-live="polite" class="visually-hidden" data-testid="events-announce"></div>');
    });
  }

  for (const lang of ['en', 'it'] as const) {
    it(`marks the panel handle on a failure, with the failure text as its name, not colour alone (${lang})`, () => {
      const t = catalogues[lang];
      expect(markup(lang, <LoadMarkView status="failed" />)).toBe(
        `<span class="load-mark" data-testid="events-mark"><span aria-hidden="true">!</span><span class="visually-hidden">${t['events.failed']}</span></span>`,
      );
    });

    it(`announces an empty window only when "verified only" emptied it, so a closed panel is not silent (${lang}, #156)`, () => {
      const t = catalogues[lang];
      expect(markup(lang, <LoadAnnouncerView status="empty" verified />)).toContain(`data-testid="events-announce">${t['events.emptyVerified']}</div>`);
      expect(markup(lang, <LoadAnnouncerView status="empty" />)).toContain('data-testid="events-announce"></div>');
      // A failure still wins, and a filtered view with events announces nothing.
      expect(markup(lang, <LoadAnnouncerView status="failed" verified />)).toContain(`data-testid="events-announce">${t['events.failed']}</div>`);
      for (const status of ['shown', 'loading', 'partial', 'none'] as const) {
        expect(markup(lang, <LoadAnnouncerView status={status} verified />)).toContain('data-testid="events-announce"></div>');
      }
    });

    it(`announces a failure once, in one live region outside the panel body; the notice is not live (${lang})`, () => {
      const t = catalogues[lang];
      expect(markup(lang, <LoadAnnouncerView status="failed" />)).toContain(`data-testid="events-announce">${t['events.failed']}</div>`);
      expect(markup(lang, <LoadStateView status="failed" onRetry={vi.fn()} />)).not.toContain('aria-live');
    });
  }
});
