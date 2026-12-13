import { describe, expect, it } from 'vitest';
import { EMPTY, reduce, type Selected } from './store';

/** Issue #13: the selection state the map writes and the panel reads. */

const milan: Selected = { e: 'wd:Q153529', agg: false, rowId: 'geo:11e481d4b5e5f4ae', name: { n: 'Duchy of Milan', nIt: 'Ducato di Milano' }, detail: null };
const hre: Selected = { e: 'wd:Q12548', agg: true, rowId: 'geo:10d7c1d44d8bcbb3', name: { n: '(Holy Roman Empire)', nIt: 'Sacro Romano Impero' }, detail: null };

describe('Back to a polity (#58 PR 3, Q7)', () => {
  it('a select from Back carries the list to open again and its row; any other select, a clear or a replace drops it', () => {
    const reopen = { list: 'places' as const, row: 'wd:Q5116973' };
    const back = reduce(EMPTY, { type: 'select', selected: milan, via: 'keyboard', reopen });
    expect(back.reopen).toEqual(reopen);
    expect(back.focusRequest).toBe(1); // the name takes focus first
    expect(reduce(back, { type: 'update', selected: { ...milan, rowId: 'geo:a242c2c20518fc6c' }, lang: 'en' }).reopen).toEqual(reopen);
    expect(reduce(back, { type: 'select', selected: hre, via: 'pointer' }).reopen).toBeNull();
    expect(reduce(back, { type: 'clear' }).reopen).toBeNull();
    expect(reduce(back, { type: 'replace' }).reopen).toBeNull();
    expect(EMPTY.reopen).toBeNull();
  });

  it('is used once: after the related lists open its list, `reopened` clears it and keeps the rest', () => {
    const back = reduce(EMPTY, { type: 'select', selected: milan, via: 'keyboard', reopen: { list: 'events', row: 'wd:Q1355145' } });
    const used = reduce(back, { type: 'reopened' });
    expect(used.reopen).toBeNull();
    expect(used.selected).toBe(back.selected);
    expect(used.announce).toBe(back.announce);
    expect(used.focusRequest).toBe(back.focusRequest);
    expect(reduce(used, { type: 'reopened' })).toBe(used); // nothing to clear: the same state
  });
});

describe('polity selection state', () => {
  it('selects, announces the name, and asks for focus only after a keyboard selection', () => {
    const byPointer = reduce(EMPTY, { type: 'select', selected: milan, via: 'pointer' });
    expect(byPointer.selected).toBe(milan);
    expect(byPointer.announce).toEqual({ kind: 'selected', name: milan.name });
    expect(byPointer.focusRequest).toBe(0);
    expect(reduce(byPointer, { type: 'select', selected: hre, via: 'keyboard' }).focusRequest).toBe(1);
  });

  it('updates the row of the same selection only, so a late answer for an older one is dropped', () => {
    const s = reduce(EMPTY, { type: 'select', selected: milan, via: 'pointer' });
    const next = { ...milan, rowId: 'geo:a242c2c20518fc6c' };
    const same = reduce(s, { type: 'update', selected: next, lang: 'en' });
    expect(same.selected).toBe(next);
    expect(same.announce).toBe(s.announce); // same name: nothing new to say
    expect(reduce(s, { type: 'update', selected: hre, lang: 'en' })).toBe(s);
    expect(reduce(s, { type: 'update', selected: { ...milan, agg: true }, lang: 'en' })).toBe(s);
    expect(reduce(EMPTY, { type: 'update', selected: milan, lang: 'en' })).toBe(EMPTY);
  });

  it('clears when the polity has no shape at the new date, and says which polity and year', () => {
    const s = reduce(EMPTY, { type: 'select', selected: milan, via: 'pointer' });
    const gone = reduce(s, { type: 'gone', year: 1510 });
    expect(gone.selected).toBeNull();
    expect(gone.gone).toEqual({ name: milan.name, year: 1510 });
    expect(gone.announce).toEqual({ kind: 'gone', name: milan.name, year: 1510 });
    expect(reduce(EMPTY, { type: 'gone', year: 1510 })).toBe(EMPTY);
    // A new selection replaces the note.
    expect(reduce(gone, { type: 'select', selected: hre, via: 'pointer' }).gone).toBeNull();
  });

  it('clears quietly when an event or place replaces the selection (#57)', () => {
    const s = reduce(EMPTY, { type: 'select', selected: milan, via: 'pointer' });
    const replaced = reduce(s, { type: 'replace' });
    expect(replaced.selected).toBeNull();
    expect(replaced.announce).toBe(s.announce); // the new selection is announced, not "cleared"
    const linked = reduce(EMPTY, { type: 'link', pending: { e: 'wd:Q153529', agg: false } });
    expect(reduce(linked, { type: 'replace' }).pending).toBeNull();
    expect(reduce(EMPTY, { type: 'replace' })).toBe(EMPTY);
  });

  it('clears on request and announces it; clearing nothing changes nothing', () => {
    const s = reduce(EMPTY, { type: 'select', selected: milan, via: 'pointer' });
    const cleared = reduce(s, { type: 'clear' });
    expect(cleared.selected).toBeNull();
    expect(cleared.announce).toEqual({ kind: 'cleared' });
    expect(reduce(EMPTY, { type: 'clear' })).toBe(EMPTY);
    // Clearing the "no longer exists" note keeps its announcement, not a second one.
    const gone = reduce(s, { type: 'gone', year: 1510 });
    expect(reduce(gone, { type: 'clear' }).announce).toBe(gone.announce);
  });

  it('announces an update to a row with another name', () => {
    const union = { ...hre, name: { n: '(Personal union of Kingdom of Bohemia with Kingdom of Hungary)' } };
    const s = reduce(EMPTY, { type: 'select', selected: union, via: 'pointer' });
    const renamed = { ...union, rowId: 'geo:x', name: { n: '(Personal union of Kingdom of Hungary with Kingdom of Bohemia)' } };
    expect(reduce(s, { type: 'update', selected: renamed, lang: 'en' }).announce).toEqual({ kind: 'renamed', name: renamed.name });
  });

  it('announces a rename only when the name shown in the reader\'s language changes (#65)', () => {
    const s = reduce(EMPTY, { type: 'select', selected: milan, via: 'pointer' });
    // A new English name under the same Italian label: heard in English, silent in Italian.
    const newEnglish = { ...milan, rowId: 'geo:y', name: { n: 'Duchy of Milan (Sforza)', nIt: 'Ducato di Milano' } };
    expect(reduce(s, { type: 'update', selected: newEnglish, lang: 'en' }).announce).toEqual({ kind: 'renamed', name: newEnglish.name });
    expect(reduce(s, { type: 'update', selected: newEnglish, lang: 'it' }).announce).toBe(s.announce);
    // A new Italian label under the same English name: the reverse.
    const newItalian = { ...milan, rowId: 'geo:z', name: { n: 'Duchy of Milan', nIt: 'Ducato milanese' } };
    expect(reduce(s, { type: 'update', selected: newItalian, lang: 'it' }).announce).toEqual({ kind: 'renamed', name: newItalian.name });
    expect(reduce(s, { type: 'update', selected: newItalian, lang: 'en' }).announce).toBe(s.announce);
    // The Italian label goes: an Italian reader now sees the English fallback, which is a change.
    const noItalian = { ...milan, rowId: 'geo:w', name: { n: 'Duchy of Milan' } };
    expect(reduce(s, { type: 'update', selected: noItalian, lang: 'it' }).announce).toEqual({ kind: 'renamed', name: noItalian.name });
    expect(reduce(s, { type: 'update', selected: noItalian, lang: 'en' }).announce).toBe(s.announce);
    // Same text, now marked English: the EN marker appears, which is a change too.
    const same = { ...milan, name: { n: 'Milano', nIt: 'Milano' } };
    const sameSel = reduce(EMPTY, { type: 'select', selected: same, via: 'pointer' });
    const marked = { ...same, rowId: 'geo:v', name: { n: 'Milano' } };
    expect(reduce(sameSel, { type: 'update', selected: marked, lang: 'it' }).announce).toEqual({ kind: 'renamed', name: marked.name });
    expect(reduce(sameSel, { type: 'update', selected: marked, lang: 'en' }).announce).toBe(sameSel.announce);
  });

  it('makes a new announcement object for each selection, so the same polity selected twice is heard twice', () => {
    const once = reduce(EMPTY, { type: 'select', selected: milan, via: 'pointer' });
    const twice = reduce(once, { type: 'select', selected: milan, via: 'pointer' });
    expect(twice.announce).toEqual(once.announce);
    expect(twice.announce).not.toBe(once.announce);
  });
});

describe('a selection from a link (#15)', () => {
  const waiting = { ...EMPTY, pending: { e: 'wd:Q153529', agg: false } };

  it('waits as pending, and selecting it clears the pending state', () => {
    const s = reduce(waiting, { type: 'select', selected: milan, via: 'pointer' });
    expect(s.pending).toBeNull();
    expect(s.selected).toBe(milan);
    expect(s.announce).toEqual({ kind: 'selected', name: milan.name });
  });

  it('drops an entity the map cannot find, and says so', () => {
    const s = reduce(waiting, { type: 'drop', gone: null });
    expect(s).toMatchObject({ pending: null, selected: null, unresolved: 'wd:Q153529', announce: { kind: 'unresolved', e: 'wd:Q153529' } });
    expect(reduce(s, { type: 'clear' })).toMatchObject({ unresolved: null });
  });

  it('drops an entity with no shape at the date with the usual note', () => {
    const s = reduce(waiting, { type: 'drop', gone: { name: milan.name, year: 1510 } });
    expect(s).toMatchObject({ pending: null, selected: null, gone: { name: milan.name, year: 1510 }, unresolved: null });
  });

  it('ignores a drop when nothing is pending, and a clear removes a pending selection', () => {
    expect(reduce(EMPTY, { type: 'drop', gone: null })).toBe(EMPTY);
    expect(reduce(waiting, { type: 'clear' }).pending).toBeNull();
  });
});

describe('a link pasted into the open page (review minor 2)', () => {
  it('makes its polity the pending selection, replacing the current one and any note', () => {
    const shown = reduce(EMPTY, { type: 'select', selected: milan, via: 'pointer' });
    const s = reduce(shown, { type: 'link', pending: { e: hre.e, agg: true } });
    expect(s).toMatchObject({ selected: null, gone: null, unresolved: null, pending: { e: hre.e, agg: true } });
    const noted = reduce({ ...EMPTY, pending: { e: 'wd:Q1', agg: false } }, { type: 'drop', gone: null });
    expect(reduce(noted, { type: 'link', pending: { e: milan.e, agg: false } })).toMatchObject({ unresolved: null, pending: { e: milan.e } });
  });

  it('changes nothing when the link names the polity already selected or pending', () => {
    const shown = reduce(EMPTY, { type: 'select', selected: milan, via: 'pointer' });
    expect(reduce(shown, { type: 'link', pending: { e: milan.e, agg: false } })).toBe(shown);
    const waiting = { ...EMPTY, pending: { e: milan.e, agg: false } };
    expect(reduce(waiting, { type: 'link', pending: { e: milan.e, agg: false } })).toBe(waiting);
    // The aggregate of the same entity is another polity.
    expect(reduce(shown, { type: 'link', pending: { e: milan.e, agg: true } }).pending).toEqual({ e: milan.e, agg: true });
  });

  it('keeps a search pick\'s reveal on the pending selection, so the map reveals the row it selects (#155, D5)', () => {
    const s = reduce(EMPTY, { type: 'link', pending: { e: milan.e, agg: false, reveal: { x: [9.19, 45.46] } } });
    expect(s.pending).toEqual({ e: milan.e, agg: false, reveal: { x: [9.19, 45.46] } });
    expect(s.focusRequest).toBe(0);
    // The map then selects it as a keyboard selection, so the name takes focus (D9).
    expect(reduce(s, { type: 'select', selected: milan, via: 'keyboard' }).focusRequest).toBe(1);
  });

  it('a search pick of the polity already pending adds its reveal; a plain link to it changes nothing (#155 review)', () => {
    const waiting = { ...EMPTY, pending: { e: milan.e, agg: false } };
    expect(reduce(waiting, { type: 'link', pending: { e: milan.e, agg: false, reveal: { x: [9.19, 45.46] } } }).pending).toEqual({ e: milan.e, agg: false, reveal: { x: [9.19, 45.46] } });
    const revealing = { ...EMPTY, pending: { e: milan.e, agg: false, reveal: {} } };
    expect(reduce(revealing, { type: 'link', pending: { e: milan.e, agg: false } })).toBe(revealing);
  });

  it('a search pick of the polity already selected is looked up again after a replace (#155 review)', () => {
    const shown = reduce(EMPTY, { type: 'select', selected: milan, via: 'pointer' });
    const again = reduce(reduce(shown, { type: 'replace' }), { type: 'link', pending: { e: milan.e, agg: false, reveal: {} } });
    expect(again).toMatchObject({ selected: null, pending: { e: milan.e, agg: false, reveal: {} } });
  });
});
