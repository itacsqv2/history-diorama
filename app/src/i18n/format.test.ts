import { describe, expect, it } from 'vitest';
import { formatMessage, isWellFormed, messageVariables } from './format';

const EVENTS = '{count, plural, =0 {no events} one {# event} other {# events}}';
const EVENTI = '{count, plural, =0 {nessun evento} one {# evento} other {# eventi}}';

describe('formatMessage (design 3.10)', () => {
  it('inserts variables and leaves plain text alone', () => {
    expect(formatMessage('Hello {name}', { name: 'Ada' }, 'en')).toBe('Hello Ada');
    expect(formatMessage("datato all'anno", {}, 'it')).toBe("datato all'anno");
  });

  it('writes numbers with the language separators', () => {
    expect(formatMessage('{n}', { n: 13246 }, 'en')).toBe('13,246');
    expect(formatMessage('{n}', { n: 13246 }, 'it')).toBe('13.246');
  });

  it('picks plural branches through Intl.PluralRules, exact matches first', () => {
    expect(formatMessage(EVENTS, { count: 0 }, 'en')).toBe('no events');
    expect(formatMessage(EVENTS, { count: 1 }, 'en')).toBe('1 event');
    expect(formatMessage(EVENTS, { count: 2 }, 'en')).toBe('2 events');
    expect(formatMessage(EVENTS, { count: 1500 }, 'en')).toBe('1,500 events');
    expect(formatMessage(EVENTI, { count: 1 }, 'it')).toBe('1 evento');
    expect(formatMessage(EVENTI, { count: 15000 }, 'it')).toBe('15.000 eventi');
  });

  it('falls back to other when the category has no branch', () => {
    expect(formatMessage('{n, plural, other {# items}}', { n: 1 }, 'en')).toBe('1 items');
  });

  it('formats variables nested inside a plural branch', () => {
    const msg = '{n, plural, one {# event in {place}} other {# events in {place}}}';
    expect(formatMessage(msg, { n: 3, place: 'Milano' }, 'it')).toBe('3 events in Milano');
  });

  it('keeps a missing variable visible', () => {
    expect(formatMessage('Year {year}', {}, 'en')).toBe('Year {year}');
    expect(formatMessage(EVENTS, {}, 'en')).toBe('{count}');
  });
});

describe('message checks used by the catalogue test', () => {
  it('lists variables, including those inside plural branches but not branch text', () => {
    expect([...messageVariables('{a} and {b, plural, one {# x {c}} other {events}}')].sort()).toEqual(['a', 'b', 'c']);
  });

  it('rejects malformed messages', () => {
    expect(isWellFormed(EVENTS)).toBe(true);
    expect(isWellFormed('plain text')).toBe(true);
    expect(isWellFormed('{open')).toBe(false);
    expect(isWellFormed('close}')).toBe(false);
    expect(isWellFormed('{n, plural, one {#}}')).toBe(false);
    expect(isWellFormed('{n, select, a {x} other {y}}')).toBe(false);
    expect(isWellFormed('{n, plural, sometimes {x} other {y}}')).toBe(false);
  });
});
