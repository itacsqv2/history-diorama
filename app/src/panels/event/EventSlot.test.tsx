import { describe, expect, it, vi } from 'vitest';
import { markup } from '../testing';
import { PolityContext, type PolityStore } from '../polity/store';
import { EventBoundary, EventSlot, SlotFailure } from './EventSlot';
import { EMPTY_ITEM, ItemContext, type ItemState, type ItemStore } from './store';

/**
 * #57 review M1: a failed event chunk or a render throw shows the load notice in the panel and never
 * unmounts the page. React runs error boundaries only in the browser: `app/e2e/event-detail.spec.ts`
 * blocks the chunk and checks the shell stays; these tests pin the boundary's state rules.
 */

describe('the event panel boundary', () => {
  it('fails on an error, and resets when the selection changes', () => {
    expect(EventBoundary.getDerivedStateFromError()).toEqual({ failed: true });
    expect(EventBoundary.getDerivedStateFromProps({ resetKey: '0:wd:Q1' }, { failed: true, key: '0:wd:Q1' })).toBeNull();
    expect(EventBoundary.getDerivedStateFromProps({ resetKey: '0:wd:Q2' }, { failed: true, key: '0:wd:Q1' })).toEqual({ failed: false, key: '0:wd:Q2' });
    expect(EventBoundary.getDerivedStateFromProps({ resetKey: '1:wd:Q1' }, { failed: true, key: '0:wd:Q1' })).toEqual({ failed: false, key: '1:wd:Q1' });
  });

  it('renders nothing without a selection, and does not import the panel then', () => {
    const load = vi.fn(() => new Promise<never>(() => {}));
    const store: ItemStore = { state: EMPTY_ITEM, link: vi.fn(), retry: vi.fn(), clear: vi.fn(), replace: vi.fn(), date: () => 1500, atYear: vi.fn() };
    expect(markup('en', <ItemContext value={store}><EventSlot load={load} /></ItemContext>)).toBe('');
    expect(load).not.toHaveBeenCalled();
  });

  it('waits for the chunk inside its own Suspense, so the rest of the page renders', () => {
    const load = vi.fn(() => new Promise<never>(() => {}));
    const state: ItemState = { ...EMPTY_ITEM, pending: { id: 'wd:Q1', via: 'link', redirect: true } };
    const store: ItemStore = { state, link: vi.fn(), retry: vi.fn(), clear: vi.fn(), replace: vi.fn(), date: () => 1500, atYear: vi.fn() };
    const html = markup('en', <div data-testid="shell"><ItemContext value={store}><EventSlot load={load} /></ItemContext></div>);
    expect(html).toBe('<div data-testid="shell"><div class="event-slot"></div></div>');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shows the notice with a focusable note and Retry; the browser moves focus there and Escape clears (spec)', () => {
    const store: ItemStore = { state: EMPTY_ITEM, link: vi.fn(), retry: vi.fn(), clear: vi.fn(), replace: vi.fn(), date: () => 1500, atYear: vi.fn() };
    const polity = { focusMap: { current: null } } as unknown as PolityStore;
    const html = markup(
      'en',
      <PolityContext value={polity}>
        <ItemContext value={store}>
          <SlotFailure focusNote onRetry={vi.fn()} />
        </ItemContext>
      </PolityContext>,
    );
    expect(html).toContain('<p tabindex="-1" data-testid="event-failed">The details could not be loaded.</p>');
    expect(html).toContain('data-testid="event-retry"');
  });
});
