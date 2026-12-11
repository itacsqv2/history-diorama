import { describe, expect, it } from 'vitest';
import type { DetailShard } from '@diorama/schema';
import { standin } from '../../data/standins';
import { EMPTY_ITEM, itemLabel, reduceItem, type ItemSelected } from './store';

/** #57: the event and place selection state the shell holds and the panel reads. */

const record = (standin('events/1450-1500.json') as { records: { id: string; title: Record<string, string> }[] }).records.find(
  (r) => r.id === 'wd:Q128910#P571',
)!;
const supper: ItemSelected = {
  id: record.id,
  kind: 'event',
  detail: { id: record.id, kind: 'event', record, relationships: [], relatedEvents: [] } as unknown as DetailShard,
};
const requested = (id: string, via: 'link' | 'pointer' | 'keyboard' | 'panel' = 'link') => reduceItem(EMPTY_ITEM, { type: 'request', id, via });

describe('item selection state', () => {
  it('loads, then selects and announces the title', () => {
    const s = requested(supper.id);
    expect(s.pending).toEqual({ id: supper.id, via: 'link' });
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
    const newer = reduceItem(requested('wd:Q1'), { type: 'request', id: supper.id, via: 'link' });
    expect(reduceItem(newer, { type: 'loaded', requested: 'wd:Q1', selected: supper })).toBe(newer);
    expect(reduceItem(newer, { type: 'failed', id: 'wd:Q1' })).toBe(newer);
    expect(reduceItem(newer, { type: 'unknown', id: 'wd:Q1' })).toBe(newer);
  });

  it('keeps a failed ID for Retry, and a new request clears the failure', () => {
    const failed = reduceItem(requested(supper.id, 'keyboard'), { type: 'failed', id: supper.id });
    expect(failed.failed).toEqual({ id: supper.id, via: 'keyboard' });
    expect(failed.selected).toBeNull();
    expect(reduceItem(failed, { type: 'request', id: supper.id, via: 'keyboard' }).failed).toBeNull();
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
