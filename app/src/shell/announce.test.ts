import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import it_ from '../i18n/it.json';
import { translator, type Catalogue } from '../i18n/catalogue';
import { announcement, type Settled } from './announce';

const tEn = translator(en as Catalogue, 'en');
const tIt = translator(it_ as Catalogue, 'it');
const base: Settled = { t: 1500, span: 200, projection: 'globe' };

describe('the view announcement (#206)', () => {
  it('says nothing when nothing changed', () => {
    expect(announcement(base, { ...base }, 'en', tEn)).toBeNull();
  });

  it('says the date and the resolution after a date change, in each language', () => {
    expect(announcement(base, { ...base, t: 1450 }, 'en', tEn)).toBe('Date 1450, viewing decades');
    expect(announcement(base, { ...base, t: 1450 }, 'it', tIt)).toBe('Data 1450, vista per decenni');
  });

  it('says the date and the new resolution after a window change', () => {
    expect(announcement(base, { ...base, span: 6000 }, 'en', tEn)).toBe('Date 1500s, viewing centuries');
  });

  it('says nothing for a window change inside the same resolution', () => {
    expect(announcement(base, { ...base, span: 150 }, 'en', tEn)).toBeNull();
  });

  it('says the projection after it changes, in each language', () => {
    expect(announcement(base, { ...base, projection: 'flat' }, 'en', tEn)).toBe('Map shown as a flat map');
    expect(announcement({ ...base, projection: 'flat' }, base, 'it', tIt)).toBe('Mappa mostrata come globo');
  });

  it('says both, the projection first, when both changed', () => {
    expect(announcement(base, { t: 44, span: 200, projection: 'flat' }, 'en', tEn)).toBe(
      'Map shown as a flat map. Date 44 CE, viewing decades',
    );
  });
});
