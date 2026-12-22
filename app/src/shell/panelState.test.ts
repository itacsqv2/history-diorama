import { describe, expect, it } from 'vitest';
import { escapeCollapses, PANEL_CLOSED, panelReducer, type PanelState } from './panelState';

const open: PanelState = { open: true, expanded: false };
const expanded: PanelState = { open: true, expanded: true };

describe('the context panel state', () => {
  it('starts collapsed to its handle, at the default width', () => {
    expect(PANEL_CLOSED).toEqual({ open: false, expanded: false });
  });

  it('the handle opens at the default width and closes, resetting the expansion', () => {
    expect(panelReducer(PANEL_CLOSED, { type: 'toggle' })).toEqual(open);
    expect(panelReducer(open, { type: 'toggle' })).toEqual(PANEL_CLOSED);
    expect(panelReducer(expanded, { type: 'toggle' })).toEqual(PANEL_CLOSED);
  });

  it('the expand button widens an open panel and narrows it again', () => {
    expect(panelReducer(open, { type: 'expand' })).toEqual(expanded);
    expect(panelReducer(expanded, { type: 'expand' })).toEqual(open);
  });

  it('the expand button does nothing on a collapsed panel', () => {
    expect(panelReducer(PANEL_CLOSED, { type: 'expand' })).toBe(PANEL_CLOSED);
  });

  it('a selection while expanded keeps the panel expanded', () => {
    expect(panelReducer(expanded, { type: 'open', open: true })).toBe(expanded);
    expect(panelReducer(open, { type: 'open', open: true })).toBe(open);
    expect(panelReducer(PANEL_CLOSED, { type: 'open', open: true })).toEqual(open);
  });

  it('closing the panel (a journey peek on a phone) resets the expansion', () => {
    expect(panelReducer(expanded, { type: 'open', open: false })).toEqual(PANEL_CLOSED);
    expect(panelReducer(PANEL_CLOSED, { type: 'open', open: false })).toBe(PANEL_CLOSED);
  });

  it('Escape narrows an expanded panel and keeps it open; otherwise it is not the panel state’s', () => {
    expect(escapeCollapses(expanded)).toBe(true);
    expect(panelReducer(expanded, { type: 'escape' })).toEqual(open);
    expect(escapeCollapses(open)).toBe(false);
    expect(panelReducer(open, { type: 'escape' })).toBe(open);
    expect(escapeCollapses(PANEL_CLOSED)).toBe(false);
    expect(panelReducer(PANEL_CLOSED, { type: 'escape' })).toBe(PANEL_CLOSED);
  });
});
