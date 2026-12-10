import { describe, expect, it } from 'vitest';
import { hashValue, hashWith, numberValue } from './hash';

describe('hash segments (design 3.8)', () => {
  it('reads a key among others, the first segment winning', () => {
    expect(hashValue('#t=1500&lang=it', 'lang')).toBe('it');
    expect(hashValue('t=1&t=2', 't')).toBe('1');
    expect(hashValue('#t=1500', 's')).toBeNull();
    expect(hashValue('#=5&s', 's')).toBeNull();
  });

  it('reads plain decimal numbers only', () => {
    expect(numberValue('#z=3.25', 'z')).toBe(3.25);
    expect(numberValue('#z=-2', 'z')).toBe(-2);
    for (const bad of ['1e3', '', 'abc', '3.', '.5', '0x10', 'Infinity']) expect(numberValue(`#z=${bad}`, 'z'), bad).toBeNull();
  });

  it('sets, adds and removes keys and keeps every other segment in place', () => {
    expect(hashWith('#lang=it', { t: '1450', s: '100' })).toBe('#lang=it&t=1450&s=100');
    expect(hashWith('#t=1500&lang=en&z=3', { z: '4', c: '1,2' })).toBe('#t=1500&lang=en&z=4&c=1,2');
    expect(hashWith('#sel=wd:Q1,1500&lang=en', { sel: null })).toBe('#lang=en');
    expect(hashWith('#lang=en', { sel: null })).toBe('#lang=en');
    expect(hashWith('#s=5&t=1&t=2&&lang=en&foo', { t: '1450' })).toBe('#s=5&t=1450&lang=en&foo');
    expect(hashWith('', {})).toBe('#');
  });
});
