import { describe, expect, it } from 'vitest';
import { onBoxKey, onSearchKey, type BoxState, type PopupState } from './popup';

const open: PopupState = { open: true, active: 0, count: 3, text: true, expanded: false };

describe('the search box keyboard model (#155, APG combobox)', () => {
  it('Down and Up move the active option and wrap', () => {
    expect(onSearchKey(open, 'ArrowDown')).toEqual({ handled: true, active: 1 });
    expect(onSearchKey({ ...open, active: 2 }, 'ArrowDown')).toEqual({ handled: true, active: 0 });
    expect(onSearchKey(open, 'ArrowUp')).toEqual({ handled: true, active: 2 });
    expect(onSearchKey({ ...open, active: 2 }, 'ArrowUp')).toEqual({ handled: true, active: 1 });
  });

  it('Down opens a closed popup with text; Alt+Down opens without moving', () => {
    expect(onSearchKey({ ...open, open: false }, 'ArrowDown')).toEqual({ handled: true, open: true, active: 0 });
    expect(onSearchKey({ ...open, open: false, text: false }, 'ArrowDown')).toEqual({ handled: false });
    expect(onSearchKey(open, 'ArrowDown', true)).toEqual({ handled: true });
  });

  it('Enter picks the active option, and does nothing without one', () => {
    expect(onSearchKey({ ...open, active: 1 }, 'Enter')).toEqual({ handled: true, pick: 1 });
    expect(onSearchKey({ ...open, active: -1 }, 'Enter')).toEqual({ handled: false });
    expect(onSearchKey({ ...open, open: false }, 'Enter')).toEqual({ handled: false });
  });

  it('Escape closes, then clears, then on the phone collapses the field', () => {
    expect(onSearchKey(open, 'Escape')).toEqual({ handled: true, open: false });
    expect(onSearchKey({ ...open, open: false }, 'Escape')).toEqual({ handled: true, clear: true });
    expect(onSearchKey({ ...open, open: false, text: false, expanded: true }, 'Escape')).toEqual({ handled: true, collapse: true });
    expect(onSearchKey({ ...open, open: false, text: false }, 'Escape')).toEqual({ handled: false });
  });

  it('Tab closes the popup without picking and moves on', () => {
    expect(onSearchKey(open, 'Tab')).toEqual({ handled: false, open: false });
    expect(onSearchKey({ ...open, open: false }, 'Tab')).toEqual({ handled: false });
  });

  it('leaves other keys, Home and End included, to the field', () => {
    for (const key of ['Home', 'End', 'a', 'ArrowLeft']) expect(onSearchKey(open, key)).toEqual({ handled: false });
  });
});

describe('the search box\'s key rule (#155 e2e finding)', () => {
  const box: BoxState = { open: false, active: -1, options: ['result', 'result', 'result'], text: true, expanded: false, fresh: true, failed: false };

  it('Down on a popup that Tab closed reopens it on the first option, and Enter then picks it', () => {
    expect(onBoxKey(box, 'ArrowDown')).toEqual({ handled: true, open: true, active: 0 });
    expect(onBoxKey({ ...box, open: true, active: 0 }, 'Enter')).toEqual({ handled: true, pick: 0 });
  });

  it('reopened over options that do not answer the current text yet, Enter picks nothing', () => {
    expect(onBoxKey({ ...box, fresh: false }, 'ArrowDown')).toEqual({ handled: true, open: true, active: 0 });
    expect(onBoxKey({ ...box, open: true, active: 0, fresh: false }, 'Enter')).toEqual({ handled: true });
    // The date option is computed from the current text, so it is never stale.
    expect(onBoxKey({ ...box, options: ['date', 'result'], open: true, active: 0, fresh: false }, 'Enter')).toEqual({ handled: true, pick: 0 });
  });

  it('with the failed notice shown, Tab goes on to Retry and the popup stays open', () => {
    expect(onBoxKey({ ...box, open: true, options: [], failed: true }, 'Tab')).toEqual({ handled: false });
  });
});
