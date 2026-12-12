import { describe, expect, it, vi } from 'vitest';
import type { DetailShard } from '@diorama/schema';
import { standin } from '../../data/standins';
import type { Restored } from '../../data/restore';
import { applyLink, createItemRunner, EMPTY_ITEM, shownStack, retryFailed, itemLabel, linkPlan, reduceItem, type ItemAction, type ItemSelected, type ItemState, type ItemVia } from './store';

/** #57: the event and place selection state the shell holds and the panel reads. */

const record = (standin('events/1450-1500.json') as { records: { id: string; title: Record<string, string> }[] }).records.find(
  (r) => r.id === 'wd:Q128910#P571',
)!;
const supper: ItemSelected = {
  id: record.id,
  kind: 'event',
  detail: { id: record.id, kind: 'event', record, relationships: [], relatedEvents: [] } as unknown as DetailShard,
};
const requested = (id: string, via: 'link' | 'pointer' | 'keyboard' | 'panel' = 'link') => reduceItem(EMPTY_ITEM, { type: 'request', id, via, redirect: via === 'link' });

describe('item selection state', () => {
  it('loads, then selects and announces the title', () => {
    const s = requested(supper.id);
    expect(s.pending).toEqual({ id: supper.id, via: 'link', redirect: true });
    const done = reduceItem(s, { type: 'loaded', requested: supper.id, selected: supper });
    expect(done.selected).toBe(supper);
    expect(done.pending).toBeNull();
    expect(done.announce).toEqual({ kind: 'selected', title: record.title });
    expect(itemLabel(supper.detail)).toBe(record.title);
  });

  it('asks for focus after a keyboard or panel selection, not after a link or pointer one (#78)', () => {
    const load = (via: 'link' | 'pointer' | 'keyboard' | 'panel') =>
      reduceItem(requested(supper.id, via), { type: 'loaded', requested: supper.id, selected: supper }).focusRequest;
    expect([load('link'), load('pointer'), load('keyboard'), load('panel')]).toEqual([0, 0, 1, 1]);
  });

  it('keeps the selection under the redirect target, and drops an answer for an ID no longer loading', () => {
    const redirected = reduceItem(requested('wd:Q1001#P571'), { type: 'loaded', requested: 'wd:Q1001#P571', selected: supper });
    expect(redirected.selected?.id).toBe(supper.id);
    const newer = reduceItem(requested('wd:Q1'), { type: 'request', id: supper.id, via: 'link', redirect: true });
    expect(reduceItem(newer, { type: 'loaded', requested: 'wd:Q1', selected: supper })).toBe(newer);
    expect(reduceItem(newer, { type: 'failed', id: 'wd:Q1' })).toBe(newer);
    expect(reduceItem(newer, { type: 'unknown', id: 'wd:Q1' })).toBe(newer);
  });

  it('keeps a failed ID for Retry, and a new request clears the failure', () => {
    const failed = reduceItem(requested(supper.id, 'keyboard'), { type: 'failed', id: supper.id });
    expect(failed.failed).toEqual({ id: supper.id, via: 'keyboard', redirect: false });
    expect(failed.selected).toBeNull();
    expect(reduceItem(failed, { type: 'request', id: supper.id, via: 'keyboard', redirect: false }).failed).toBeNull();
  });

  it('drops an unknown ID with a note and an announcement (AC-12)', () => {
    const s = reduceItem(requested('wd:Q244952#P999'), { type: 'unknown', id: 'wd:Q244952#P999' });
    expect(s.unresolved).toBe('wd:Q244952#P999');
    expect(s.announce).toEqual({ kind: 'unresolved', id: 'wd:Q244952#P999' });
  });

  it('clears with "cleared" only when something was selected; replace clears quietly', () => {
    const s = reduceItem(requested(supper.id), { type: 'loaded', requested: supper.id, selected: supper });
    expect(reduceItem(s, { type: 'clear' }).announce).toEqual({ kind: 'cleared' });
    const replaced = reduceItem(s, { type: 'replace' });
    expect(replaced.selected).toBeNull();
    expect(replaced.announce).toBe(s.announce);
    expect(reduceItem(requested('wd:Q1'), { type: 'clear' }).announce).toBeNull();
    expect(reduceItem(EMPTY_ITEM, { type: 'clear' })).toBe(EMPTY_ITEM);
    expect(reduceItem(EMPTY_ITEM, { type: 'replace' })).toBe(EMPTY_ITEM);
  });
});

/** A restore whose answers the test hands out one by one, in any order. */
function deferred() {
  const calls: { id: string; reload: boolean; redirect: boolean; resolve: (r: Restored) => void; reject: (e: unknown) => void }[] = [];
  const restore = (id: string, options: { reload?: boolean; redirect?: boolean }) =>
    new Promise<Restored>((resolve, reject) => calls.push({ id, reload: options.reload ?? false, redirect: options.redirect ?? false, resolve, reject }));
  return { calls, restore };
}

/** The runner over the real reducer, with the state it leads to. */
function harness() {
  const { calls, restore } = deferred();
  let state: ItemState = EMPTY_ITEM;
  const actions: ItemAction[] = [];
  const dispatch = (a: ItemAction) => {
    actions.push(a);
    state = reduceItem(state, a);
  };
  const callbacks = { onSelect: vi.fn(), onEntity: vi.fn(), onRequest: vi.fn() };
  const runner = createItemRunner(dispatch, () => callbacks, restore);
  return { calls, runner, callbacks, actions, dispatch, now: () => state };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const event = { kind: 'event' as const, id: supper.id, detail: supper.detail };

describe('the item runner (the loads behind the store)', () => {
  it('requests, clears the polity in the same step, and selects on the answer', async () => {
    const h = harness();
    h.runner.run(supper.id, 'pointer', false);
    expect(h.now().pending).toEqual({ id: supper.id, via: 'pointer', redirect: false });
    expect(h.callbacks.onRequest).toHaveBeenCalledTimes(1);
    h.calls[0]!.resolve(event);
    await flush();
    expect(h.now().selected?.id).toBe(supper.id);
    expect(h.callbacks.onSelect).toHaveBeenCalledTimes(1);
  });

  it('asks for focus when Enter on a marker selects the event, not when a click or tap does (#57 PR 3, #78)', async () => {
    const h = harness();
    h.runner.run(supper.id, 'keyboard', false);
    h.calls[0]!.resolve(event);
    await flush();
    expect(h.now().selected?.id).toBe(supper.id);
    expect(h.now().focusRequest).toBe(1);
    // A click on another marker: selected, and focus stays on the map.
    h.runner.run('wd:Q244952#P571', 'pointer', false);
    h.calls[1]!.resolve({ ...event, id: 'wd:Q244952#P571' });
    await flush();
    expect(h.now().selected?.id).toBe('wd:Q244952#P571');
    expect(h.now().focusRequest).toBe(1);
    // A failed keyboard selection asks for no focus: the panel's failure note handles it.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.runner.run(supper.id, 'keyboard', false);
    h.calls[2]!.reject(new Error('HTTP 500'));
    await flush();
    expect(h.now().failed).toEqual({ id: supper.id, via: 'keyboard', redirect: false });
    expect(h.now().focusRequest).toBe(1);
    error.mockRestore();
  });

  /** The store's own `link`, on the harness's runner and state. */
  const link = (h: ReturnType<typeof harness>, id: string, via: ItemVia) => applyLink(h.runner, h.dispatch, h.now(), id, via);

  it('keeps A when the reader picks A again while B loads; B never lands (review I1 on #105)', async () => {
    const h = harness();
    expect(link(h, supper.id, 'pointer')).toBe('run');
    h.calls[0]!.resolve(event);
    await flush();
    expect(link(h, 'wd:Q244952#P571', 'pointer')).toBe('run'); // B pending
    expect(h.now().pending?.id).toBe('wd:Q244952#P571');
    expect(link(h, supper.id, 'pointer')).toBe('keep'); // A again, before B's detail arrives
    expect(h.now().pending).toBeNull();
    expect(h.now().selected?.id).toBe(supper.id);
    h.calls[1]!.resolve({ ...event, id: 'wd:Q244952#P571' }); // B's late answer
    await flush();
    expect(h.now().selected?.id).toBe(supper.id);
    expect(h.calls).toHaveLength(2); // A was not loaded again
    expect(h.now().focusRequest).toBe(0); // a click leaves focus on the map
  });

  it('drops a late entity answer for B after A was picked again: A stays and no polity is linked', async () => {
    const h = harness();
    link(h, supper.id, 'pointer');
    h.calls[0]!.resolve(event);
    await flush();
    link(h, 'wd:Q153529', 'pointer'); // B, whose detail turns out to be a polity entity
    expect(link(h, supper.id, 'pointer')).toBe('keep');
    h.calls[1]!.resolve({ kind: 'entity', id: 'wd:Q153529' });
    await flush();
    expect(h.callbacks.onEntity).not.toHaveBeenCalled();
    expect(h.now().selected?.id).toBe(supper.id);
  });

  it('keeps A on Enter too, and then moves focus to its title (#78)', async () => {
    const h = harness();
    link(h, supper.id, 'keyboard');
    h.calls[0]!.resolve(event);
    await flush();
    expect(h.now().focusRequest).toBe(1);
    link(h, 'wd:Q244952#P571', 'keyboard');
    expect(link(h, supper.id, 'keyboard')).toBe('keep');
    h.calls[1]!.resolve({ ...event, id: 'wd:Q244952#P571' });
    await flush();
    expect(h.now().selected?.id).toBe(supper.id);
    expect(h.now().focusRequest).toBe(2);
  });

  it('does nothing for an ID already loading, or selected with nothing loading', () => {
    const loaded = reduceItem(requested(supper.id), { type: 'loaded', requested: supper.id, selected: supper });
    expect(linkPlan(loaded, supper.id)).toBe('none');
    expect(linkPlan(requested(supper.id), supper.id)).toBe('none');
    expect(linkPlan(loaded, 'wd:Q1')).toBe('run');
    expect(reduceItem(loaded, { type: 'keep', via: 'pointer' })).toBe(loaded);
  });

  it('turns a load error into the failed state, and opens the panel to say so', async () => {
    const h = harness();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.runner.run(supper.id, 'link', false);
    h.calls[0]!.reject(new Error('details/67.json: HTTP 500'));
    await flush();
    expect(h.now().failed).toEqual({ id: supper.id, via: 'link', redirect: true });
    expect(h.callbacks.onSelect).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it('runs Retry as a panel selection, past the cache, so the title takes focus (#78)', async () => {
    const h = harness();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.runner.run(supper.id, 'link', false);
    h.calls[0]!.reject(new Error('HTTP 500'));
    await flush();
    // What the store's retry() does with the failed ID.
    h.runner.run(h.now().failed!.id, 'panel', true);
    expect(h.calls[1]).toMatchObject({ id: supper.id, reload: true });
    h.calls[1]!.resolve(event);
    await flush();
    expect(h.now().selected?.id).toBe(supper.id);
    expect(h.now().focusRequest).toBe(1);
    error.mockRestore();
  });

  it('follows the redirect map for a link, and again on its Retry and a second Retry (#69)', async () => {
    const h = harness();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.runner.run('wd:Q25487388', 'link', false);
    expect(h.calls[0]).toMatchObject({ id: 'wd:Q25487388', reload: false, redirect: true });
    h.calls[0]!.reject(new Error('wd:Q25487388 is not in its shard, and the redirect map did not load'));
    await flush();
    retryFailed(h.runner, h.now());
    expect(h.calls[1]).toMatchObject({ id: 'wd:Q25487388', reload: true, redirect: true });
    expect(h.now().pending).toEqual({ id: 'wd:Q25487388', via: 'panel', redirect: true });
    h.calls[1]!.reject(new Error('HTTP 500'));
    await flush();
    retryFailed(h.runner, h.now());
    expect(h.calls[2]).toMatchObject({ redirect: true });
    error.mockRestore();
  });

  it('never follows the redirect map for a click, a key or a panel button, nor on their Retry (#69)', async () => {
    const h = harness();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const via of ['pointer', 'keyboard', 'panel'] as const) h.runner.run(supper.id, via, false);
    expect(h.calls.map((c) => c.redirect)).toEqual([false, false, false]);
    h.calls[2]!.reject(new Error('HTTP 500'));
    await flush();
    expect(h.now().failed).toEqual({ id: supper.id, via: 'panel', redirect: false });
    retryFailed(h.runner, h.now());
    expect(h.calls[3]).toMatchObject({ reload: true, redirect: false });
    error.mockRestore();
  });

  it('drops a late answer after a clear, after a newer request, and after the same ID is asked again', async () => {
    const h = harness();
    h.runner.run(supper.id, 'link', false);
    h.runner.cancel();
    h.dispatch({ type: 'clear' });
    h.calls[0]!.resolve(event);
    await flush();
    expect(h.now().selected).toBeNull();

    h.runner.run('wd:Q1', 'link', false);
    h.runner.run(supper.id, 'link', false);
    h.calls[1]!.resolve({ kind: 'unknown' }); // the first answer arrives last-but-one
    await flush();
    expect(h.now().unresolved).toBeNull();
    expect(h.now().pending?.id).toBe(supper.id);

    h.runner.run(supper.id, 'pointer', false); // the same ID again
    h.calls[2]!.resolve(event); // the older request for it
    await flush();
    expect(h.now().selected).toBeNull();
    h.calls[3]!.resolve(event);
    await flush();
    expect(h.now().selected?.id).toBe(supper.id);
  });

  it('hands an entity to the polity store, quietly (Q2)', async () => {
    const h = harness();
    h.runner.run('wd:Q153529', 'link', false);
    h.calls[0]!.resolve({ kind: 'entity', id: 'wd:Q153529' });
    await flush();
    expect(h.callbacks.onEntity).toHaveBeenCalledWith('wd:Q153529');
    expect(h.now().pending).toBeNull();
    expect(h.now().announce).toBeNull();
  });
});

describe('a place and Back (#58 PR 2)', () => {
  /** Santa Maria delle Grazie as its detail shard has it on the fixture build (`details/a4.json`). */
  const placeDetail = {
    id: 'wd:Q244952',
    kind: 'place',
    record: {
      id: 'wd:Q244952',
      names: { en: 'Santa Maria delle Grazie', it: 'chiesa di Santa Maria delle Grazie' },
      point: { type: 'Point', coordinates: [9.1711111111111, 45.465833333333] },
      placeType: 'religious-building',
      interval: { start: 1401 },
      eventIds: ['wd:Q128910', 'wd:Q244952#P571'],
    },
    relationships: [],
    relatedEvents: [{ id: 'wd:Q128910', chunks: ['1050-1500'] }, { id: 'wd:Q244952#P571', chunks: ['long-1000-1500', 'long-1500-1800'] }],
  } as unknown as DetailShard;
  const place = { kind: 'place' as const, id: 'wd:Q244952', detail: placeDetail };
  const supperEvent = { kind: 'event' as const, id: 'wd:Q128910', detail: { ...supper.detail, id: 'wd:Q128910' } as DetailShard };

  it('holds a place as the one selection, labelled by its names', async () => {
    const h = harness();
    h.runner.run(place.id, 'pointer', false);
    h.calls[0]!.resolve(place);
    await flush();
    expect(h.now().selected).toEqual({ id: place.id, kind: 'place', detail: placeDetail });
    expect(h.now().announce).toEqual({ kind: 'selected', title: (placeDetail.record as { names: unknown }).names });
    expect(h.callbacks.onRequest).toHaveBeenCalledTimes(1); // the polity is replaced in the same step
  });

  it('gives an event a history row opened a Back to its place, and Back focuses that row, not the title', async () => {
    const h = harness();
    h.runner.run(place.id, 'pointer', false);
    h.calls[0]!.resolve(place);
    await flush();
    // A history row: a panel selection carrying where Back returns.
    applyLink(h.runner, h.dispatch, h.now(), 'wd:Q128910', 'panel', { back: { place: place.id, row: 'wd:Q128910' } });
    expect(h.calls[1]).toMatchObject({ id: 'wd:Q128910', redirect: false });
    h.calls[1]!.resolve(supperEvent);
    await flush();
    expect(h.now().back).toEqual({ place: place.id, row: 'wd:Q128910' });
    expect(h.now().focusRow).toBeNull();
    const before = h.now().focusRequest;
    // Back, as the event panel's button does it.
    const back = h.now().back as { place: string; row: string };
    applyLink(h.runner, h.dispatch, h.now(), back.place, 'panel', { focusRow: back.row });
    expect(h.calls[2]).toMatchObject({ id: place.id, redirect: false, reload: false });
    h.calls[2]!.resolve(place);
    await flush();
    expect(h.now().selected?.id).toBe(place.id);
    expect(h.now().focusRow).toBe('wd:Q128910');
    expect(h.now().focusRequest).toBe(before + 1);
    expect(h.now().back).toBeNull(); // one level (Q7)
  });

  it('drops the row Back named once the place is picked afresh: Enter on it then focuses the title (m3, #78)', async () => {
    const h = harness();
    h.runner.run(place.id, 'panel', false, false, { focusRow: 'wd:Q128910' });
    h.calls[0]!.resolve(place);
    await flush();
    expect(h.now().focusRow).toBe('wd:Q128910');
    // A click on another marker starts a load; Enter on the church's square keeps the place.
    applyLink(h.runner, h.dispatch, h.now(), 'wd:Q128910', 'pointer');
    const before = h.now().focusRequest;
    expect(applyLink(h.runner, h.dispatch, h.now(), place.id, 'keyboard')).toBe('keep');
    expect(h.now().focusRequest).toBe(before + 1);
    expect(h.now().focusRow).toBeNull(); // the title takes focus, not the old row
    // A new selection never inherits it either.
    applyLink(h.runner, h.dispatch, h.now(), 'wd:Q128910', 'keyboard');
    h.calls.at(-1)!.resolve(supperEvent);
    await flush();
    expect(h.now().focusRow).toBeNull();
  });

  it('keeps Back and the row through a failed load, so Retry returns the same way', async () => {
    const h = harness();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.runner.run('wd:Q128910', 'panel', false, false, { back: { place: place.id, row: 'wd:Q128910' } });
    h.calls[0]!.reject(new Error('HTTP 500'));
    await flush();
    expect(h.now().failed).toEqual({ id: 'wd:Q128910', via: 'panel', redirect: false, back: { place: place.id, row: 'wd:Q128910' } });
    expect(h.now().back).toBeNull();
    retryFailed(h.runner, h.now());
    h.calls[1]!.resolve(supperEvent);
    await flush();
    expect(h.now().back).toEqual({ place: place.id, row: 'wd:Q128910' });
    error.mockRestore();
  });

  it('drops Back on any other selection, a clear and a polity replacing the item', async () => {
    const h = harness();
    h.runner.run('wd:Q128910', 'panel', false, false, { back: { place: place.id, row: 'wd:Q128910' } });
    h.calls[0]!.resolve(supperEvent);
    await flush();
    const withBack = h.now();
    expect(reduceItem(withBack, { type: 'clear' }).back).toBeNull();
    expect(reduceItem(withBack, { type: 'replace' }).back).toBeNull();
    // "Where" or a related event: a panel selection with no Back.
    applyLink(h.runner, h.dispatch, h.now(), place.id, 'panel');
    h.calls[1]!.resolve(place);
    await flush();
    expect(h.now().back).toBeNull();
    expect(h.now().focusRow).toBeNull();
  });
});

describe('places that share a point (#123)', () => {
  const placeOf = (id: string) => ({ kind: 'place' as const, id, detail: { id, kind: 'place', record: { id, names: { en: id } }, relationships: [], relatedEvents: [] } as unknown as DetailShard });
  const CHAPEL = placeOf('wd:Q429192');
  const CATHEDRAL = placeOf('wd:Q5419362');
  const ids = [CHAPEL.id, CATHEDRAL.id];

  it('carries the stack from a click through the load to the selection, without focus', async () => {
    const h = harness();
    applyLink(h.runner, h.dispatch, h.now(), CHAPEL.id, 'pointer', { stack: { ids, index: 0 } });
    expect(h.now().pending).toEqual({ id: CHAPEL.id, via: 'pointer', redirect: false, stack: { ids, index: 0 } });
    h.calls[0]!.resolve(CHAPEL);
    await flush();
    expect(h.now().stack).toEqual({ ids, index: 0 });
    expect(h.now().focusStack).toBe(false);
    expect(h.now().focusRequest).toBe(0);
  });

  it('keeps no stack for a place alone at its point, or one a link or a row opened', async () => {
    const h = harness();
    applyLink(h.runner, h.dispatch, h.now(), CHAPEL.id, 'pointer', { stack: { ids: [CHAPEL.id], index: 0 } });
    h.calls[0]!.resolve(CHAPEL);
    await flush();
    expect(h.now().stack).toBeNull();
    applyLink(h.runner, h.dispatch, h.now(), CATHEDRAL.id, 'link');
    h.calls[1]!.resolve(CATHEDRAL);
    await flush();
    expect(h.now().stack).toBeNull();
  });

  it('"Next place here" loads the next place with its stack, and asks focus for the button, not the title', async () => {
    const h = harness();
    applyLink(h.runner, h.dispatch, h.now(), CHAPEL.id, 'pointer', { stack: { ids, index: 0 } });
    h.calls[0]!.resolve(CHAPEL);
    await flush();
    applyLink(h.runner, h.dispatch, h.now(), CATHEDRAL.id, 'panel', { stack: { ids, index: 1 }, focusStack: true });
    h.calls[1]!.resolve(CATHEDRAL);
    await flush();
    expect(h.now().selected?.id).toBe(CATHEDRAL.id);
    expect(h.now().stack).toEqual({ ids, index: 1 });
    expect(h.now().focusStack).toBe(true);
    expect(h.now().focusRequest).toBe(1);
    // A click elsewhere then drops both.
    applyLink(h.runner, h.dispatch, h.now(), 'wd:Q128910', 'pointer');
    h.calls[2]!.resolve(event);
    await flush();
    expect(h.now().stack).toBeNull();
    expect(h.now().focusStack).toBe(false);
  });

  it('keeps the stack through a failed load for Retry, and drops it from the failed state', async () => {
    const h = harness();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    applyLink(h.runner, h.dispatch, h.now(), CATHEDRAL.id, 'pointer', { stack: { ids, index: 1 } });
    h.calls[0]!.reject(new Error('HTTP 500'));
    await flush();
    expect(h.now().stack).toBeNull();
    expect(h.now().failed?.stack).toEqual({ ids, index: 1 });
    retryFailed(h.runner, h.now());
    h.calls[1]!.resolve(CATHEDRAL);
    await flush();
    expect(h.now().stack).toEqual({ ids, index: 1 });
    error.mockRestore();
  });

  it('gives a kept place the stack it was picked from again, and clears drop it', async () => {
    const h = harness();
    applyLink(h.runner, h.dispatch, h.now(), CHAPEL.id, 'link');
    h.calls[0]!.resolve(CHAPEL);
    await flush();
    expect(h.now().stack).toBeNull();
    applyLink(h.runner, h.dispatch, h.now(), CATHEDRAL.id, 'pointer', { stack: { ids, index: 1 } });
    // A fast second click wraps back to the chapel while the cathedral loads: the chapel is kept.
    expect(applyLink(h.runner, h.dispatch, h.now(), CHAPEL.id, 'pointer', { stack: { ids, index: 0 } })).toBe('keep');
    expect(h.now().selected?.id).toBe(CHAPEL.id);
    expect(h.now().stack).toEqual({ ids, index: 0 });
    h.dispatch({ type: 'clear' });
    expect(h.now().stack).toBeNull();
  });
});

describe('the stack follows the drawn year (#123)', () => {
  const ids = ['wd:Q429192', 'wd:Q5419362'];
  /** The chapel from 1506 and the cathedral from 1501, as their squares have them. */
  const spans: [number, number][] = [[1506, Infinity], [1501, Infinity]];

  it('shows only the places drawn in the year, as [f, t), and drops a stack of fewer than 2', () => {
    expect(shownStack({ ids, index: 1, spans }, 1510)).toEqual({ ids, index: 1, spans });
    expect(shownStack({ ids, index: 1, spans }, 1506)).toEqual({ ids, index: 1, spans });
    // 1503: only the cathedral is drawn, so the line goes; back in 1510 it returns.
    expect(shownStack({ ids, index: 1, spans }, 1503)).toBeNull();
    // The selected place itself hidden: no line, whatever else is drawn.
    expect(shownStack({ ids: [...ids, 'wd:Q9'], index: 0, spans: [...spans, [1400, 2000]] }, 1503)).toBeNull();
    // An end bound is exclusive, as placeFilter draws it.
    expect(shownStack({ ids: [...ids, 'wd:Q9'], index: 1, spans: [[1400, 1510], [1501, Infinity], [1500, Infinity]] }, 1510)).toEqual({ ids: ['wd:Q5419362', 'wd:Q9'], index: 0, spans: [[1501, Infinity], [1500, Infinity]] });
  });

  it('reads BCE and fractional bounds as placeFilter does: f <= year < t (L4)', () => {
    // Rome from -751.7 (753 BCE as an astronomical decimal year) with the Capitoline Museums from 1471.
    const rome = { ids: ['wd:Q220', 'wd:Q333906'], index: 0, spans: [[-751.7185792349727, Infinity], [-800, Infinity]] as [number, number][] };
    expect(shownStack(rome, -752)).toBeNull(); // -752 < -751.7: Rome is not drawn yet
    expect(shownStack(rome, -751)).toEqual(rome);
    // Cherbourg-Octeville from 2000.158 and Cherbourg-en-Cotentin from 2016, at one point on the full build.
    const cherbourg = { ids: ['wd:Q160199', 'wd:Q21008210'], index: 0, spans: [[2000.1584699453551, Infinity], [1990, Infinity]] as [number, number][] };
    expect(shownStack(cherbourg, 2000)).toBeNull(); // the floored year 2000 is before 2000.158
    expect(shownStack(cherbourg, 2001)).toEqual(cherbourg);
    // A BCE end bound is exclusive too.
    expect(shownStack({ ids: ['wd:Q1', 'wd:Q2'], index: 0, spans: [[-3000, -500], [-3000, Infinity]] }, -500)).toBeNull();
    expect(shownStack({ ids: ['wd:Q1', 'wd:Q2'], index: 0, spans: [[-3000, -500], [-3000, Infinity]] }, -501)).not.toBeNull();
  });

  it('keeps a stack without intervals or before the map reports a year, and never a stack of one', () => {
    expect(shownStack({ ids, index: 0 }, 1503)).toEqual({ ids, index: 0 });
    expect(shownStack({ ids, index: 0, spans }, null)).toEqual({ ids, index: 0, spans });
    expect(shownStack({ ids: ['wd:Q1'], index: 0 }, null)).toBeNull();
    expect(shownStack(null, 1500)).toBeNull();
  });
});
