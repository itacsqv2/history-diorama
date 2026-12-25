import { describe, expect, it } from 'vitest';
import { compareEdit, compareFromHash, encodeCompare } from './compare';

describe('the cmp key (#158, design 3.8)', () => {
  it('round trips the right map\'s camera with the decimals of c and z', () => {
    expect(encodeCompare({ center: [9.1912345, 45.46], zoom: 5.12345 })).toEqual({ cmp: '9.19123,45.46,5.123' });
    expect(compareFromHash('#t=1500&cmp=9.19123,45.46,5.123')).toEqual({ center: [9.19123, 45.46], zoom: 5.123 });
    expect(compareFromHash('#cmp=-70,-12.5,0')).toEqual({ center: [-70, -12.5], zoom: 0 });
    expect(encodeCompare(null)).toEqual({ cmp: null });
  });

  it.each(['', '1,2', '1,2,3,4', '181,0,3', '0,91,3', '0,0,-1', '0,0,99', 'a,0,3', '0,,3', ' 1,2,3', '1e1,2,3', 'NaN,0,1'])('is invalid as a whole for "%s"', (value) => {
    expect(compareFromHash(`#cmp=${value}`)).toBeNull();
    expect(compareEdit('', `#cmp=${value}`, null)).toEqual({ open: false, move: null, remove: true });
  });

  it('opens on a valid key and closes when the reader removes it', () => {
    expect(compareEdit('#t=1500', '#t=1500&cmp=1,2,3', null)).toEqual({ open: true, move: { center: [1, 2], zoom: 3 }, remove: false });
    expect(compareEdit('#cmp=1,2,3', '#t=1500', { center: [1, 2], zoom: 3 })).toEqual({ open: false, move: null, remove: false });
  });

  it('leaves compare mode as it is when neither hash has the key: the button may have opened it a moment ago', () => {
    expect(compareEdit('#t=1500', '#t=1600', { center: [1, 2], zoom: 3 }).open).toBeNull();
  });

  it('does not move the map by a rounding: only text that differs from the camera\'s own encoding does (INV-1)', () => {
    const current = { center: [1.000001, 2] as [number, number], zoom: 3.0001 };
    expect(compareEdit('#t=1500&cmp=1,2,3', '#t=1600&cmp=1,2,3', current).move).toBeNull();
    expect(compareEdit('#cmp=1,2,3', '#cmp=1,2,4', current).move).toEqual({ center: [1, 2], zoom: 4 });
  });
});
