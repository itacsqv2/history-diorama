import { describe, expect, it } from 'vitest';
import { hashWith } from './hash';
import { cameraEdit, DEFAULT_PROJECTION, projectionEdit, encodeCamera, encodeSel, mapFromHash, MAX_ENTITY_LENGTH, selFromHash, type Camera, type SelKey } from './view';
import { DEFAULT_T, resolutionOf } from '../timeline/scale';
import { hashWithTime, timeFromHash } from '../timeline/url';

describe('map view in the URL hash (design 3.8, AC-12)', () => {
  it('opens on the default view when the hash has no map keys', () => {
    expect(mapFromHash('')).toEqual({ center: null, zoom: null, projection: DEFAULT_PROJECTION });
    expect(mapFromHash('#t=1500&lang=it')).toEqual({ center: null, zoom: null, projection: 'globe' });
  });

  it('reads c, z and p among other keys', () => {
    expect(mapFromHash('#t=1500&c=10.25,45.25&z=5.6&p=flat&lang=it')).toEqual({ center: [10.25, 45.25], zoom: 5.6, projection: 'flat' });
    expect(mapFromHash('#c=-180,-90&z=0')).toEqual({ center: [-180, -90], zoom: 0, projection: 'globe' });
  });

  it('falls back field by field on an invalid value', () => {
    expect(mapFromHash('#c=200,10&z=5&p=flat')).toEqual({ center: null, zoom: 5, projection: 'flat' });
    expect(mapFromHash('#c=10,95&z=5')).toMatchObject({ center: null, zoom: 5 });
    expect(mapFromHash('#c=10&z=5')).toMatchObject({ center: null, zoom: 5 });
    expect(mapFromHash('#c=10,20,30&z=5')).toMatchObject({ center: null, zoom: 5 });
    expect(mapFromHash('#c=a,b&z=5')).toMatchObject({ center: null, zoom: 5 });
    expect(mapFromHash('#c=1,2&z=23&p=flat')).toEqual({ center: [1, 2], zoom: null, projection: 'flat' });
    expect(mapFromHash('#c=1,2&z=-1')).toMatchObject({ center: [1, 2], zoom: null });
    expect(mapFromHash('#c=1,2&z=1e1')).toMatchObject({ center: [1, 2], zoom: null });
    expect(mapFromHash('#c=1,2&p=mercator')).toMatchObject({ center: [1, 2], projection: 'globe' });
  });

  it('round-trips centre and zoom to a metre and a thousandth of a zoom level', () => {
    const cameras: Camera[] = [
      { center: [10.25, 45.25], zoom: 5.6 },
      { center: [-179.999994, -85.0511287], zoom: 0 },
      { center: [9.1859123456, 45.4659876543], zoom: 21.9876 },
      { center: [-0.0000001, 0.0000004], zoom: 2.0004 },
    ];
    for (const camera of cameras) {
      const text = encodeCamera(camera);
      expect(`${text.c}${text.z}`).not.toMatch(/e/i);
      const back = mapFromHash(hashWith('', text));
      expect(Math.abs(back.center![0] - camera.center[0])).toBeLessThanOrEqual(5e-6);
      expect(Math.abs(back.center![1] - camera.center[1])).toBeLessThanOrEqual(5e-6);
      expect(Math.abs(back.zoom! - camera.zoom)).toBeLessThanOrEqual(5e-4);
    }
    expect(encodeCamera({ center: [-0.000001, 0], zoom: 3 })).toEqual({ c: '0,0', z: '3' });
  });
});

describe('the selected polity in the URL hash (design 3.3, 3.8)', () => {
  it('reads an entity and a year, with the aggregate flag last', () => {
    expect(selFromHash('#sel=wd:Q153529,1500')).toEqual({ kind: 'polity', e: 'wd:Q153529', agg: false, year: 1500 });
    expect(selFromHash('#t=-50&sel=wd:Q12544,-50,agg')).toEqual({ kind: 'polity', e: 'wd:Q12544', agg: true, year: -50 });
    expect(selFromHash('#sel=cliopatria:Some%20Name,1200')).toEqual({ kind: 'polity', e: 'cliopatria:Some%20Name', agg: false, year: 1200 });
  });

  it('rejects a malformed selection as a whole', () => {
    for (const bad of ['', 'wd:Q1,', 'wd:Q1,15.5', 'wd:Q1,1500,group', 'wd:Q1,1500,agg,x', 'Q1,1500', 'Wd:Q1,1500', 'wd:,1500', 'wd:Q 1,1500']) {
      expect(selFromHash(`#sel=${bad}`), bad).toBeNull();
    }
  });

  it('rejects an entity over 200 characters and a year over 11 digits (review minor 5)', () => {
    const long = `test:${'a'.repeat(MAX_ENTITY_LENGTH - 5)}`;
    expect(long).toHaveLength(MAX_ENTITY_LENGTH);
    expect(selFromHash(`#sel=${long},1500`)).toEqual({ kind: 'polity', e: long, agg: false, year: 1500 });
    expect(selFromHash(`#sel=${long}a,1500`)).toBeNull();
    expect(selFromHash('#sel=wd:Q1,-13800000000')).toEqual({ kind: 'polity', e: 'wd:Q1', agg: false, year: -13800000000 });
    expect(selFromHash('#sel=wd:Q1,123456789012')).toBeNull();
    expect(selFromHash(`#sel=wd:Q1,${'9'.repeat(400)}`)).toBeNull();
  });

  it('round-trips, and removes the key when nothing is selected', () => {
    const keys: SelKey[] = [
      { kind: 'polity', e: 'wd:Q153529', agg: false, year: 1500 },
      { kind: 'polity', e: 'wd:Q12544', agg: true, year: -99 },
    ];
    for (const key of keys) expect(selFromHash(hashWith('#lang=it', encodeSel(key)))).toEqual(key);
    expect(encodeSel({ kind: 'polity', e: 'wd:Q1', agg: false, year: 1500.7 })).toEqual({ sel: 'wd:Q1,1500' });
    expect(hashWith('#sel=wd:Q1,1500&lang=it', encodeSel(null))).toBe('#lang=it');
  });
});

describe('a hand-edited hash and the camera (review minor 3, AC-2)', () => {
  const here: Camera = { center: [10.250004, 45.249996], zoom: 5.60004 };
  const hash = `#${new URLSearchParams(encodeCamera(here)).toString().replace('%2C', ',')}`;

  it('stays put when the edit leaves c and z as the camera writes them', () => {
    expect(hash).toBe('#c=10.25,45.25&z=5.6');
    expect(cameraEdit(`${hash}&t=1450`, here)).toBeNull();
    expect(cameraEdit('#t=1450', here)).toBeNull();
  });

  it('moves only what the edit changed, and ignores an invalid value', () => {
    expect(cameraEdit('#c=12,40&z=5.6', here)).toEqual({ center: [12, 40] });
    expect(cameraEdit('#c=10.25,45.25&z=7', here)).toEqual({ zoom: 7 });
    expect(cameraEdit('#c=999,0&z=oops', here)).toBeNull();
  });
});

describe('a selected event or place in the URL hash (#57, design 3.8)', () => {
  it('reads a one-part sel as an item, with %23 for the # of a property event', () => {
    expect(selFromHash('#sel=wd:Q244952%23P571')).toEqual({ kind: 'item', id: 'wd:Q244952#P571' });
    expect(selFromHash('#sel=wd:Q244952')).toEqual({ kind: 'item', id: 'wd:Q244952' });
    // A literal # is read too: everything after the first # of the URL is the hash.
    expect(selFromHash('#t=1800&sel=wd:Q244952#P571')).toEqual({ kind: 'item', id: 'wd:Q244952#P571' });
  });

  it('keeps any other ID exactly as written, its %XX included', () => {
    expect(selFromHash('#sel=noaa-eq:644')).toEqual({ kind: 'item', id: 'noaa-eq:644' });
    expect(selFromHash('#sel=test:Caf%C3%A9')).toEqual({ kind: 'item', id: 'test:Caf%C3%A9' });
    expect(selFromHash('#sel=test:a%23b')).toEqual({ kind: 'item', id: 'test:a%23b' });
  });

  it('rejects two #, a # outside wd:, a bad wd: shape and an ID over 200 characters', () => {
    for (const bad of ['wd:Q1%23P2%23P3', 'wd:Q1#P2#P3', 'wd:Q1%23Q2', 'wd:Q0', 'wd:P31', 'test:a#b', 'Q1', 'wd:Q1%20', 'nope']) {
      expect(selFromHash(`#sel=${bad}`), bad).toBeNull();
    }
    const long = `test:${'a'.repeat(MAX_ENTITY_LENGTH - 5)}`;
    expect(selFromHash(`#sel=${long}`)).toEqual({ kind: 'item', id: long });
    expect(selFromHash(`#sel=${long}a`)).toBeNull();
  });

  it('reads %3A for the colon after the source, for an item and a polity, and writes it back as : (#370)', () => {
    for (const colon of ['%3A', '%3a']) {
      expect(selFromHash(`#sel=wd${colon}Q244952%23P571`)).toEqual({ kind: 'item', id: 'wd:Q244952#P571' });
      expect(selFromHash(`#sel=wd${colon}Q244952`)).toEqual({ kind: 'item', id: 'wd:Q244952' });
      expect(selFromHash(`#sel=noaa-eq${colon}644`)).toEqual({ kind: 'item', id: 'noaa-eq:644' });
      expect(selFromHash(`#sel=wd${colon}Q12544,-50,agg`)).toEqual({ kind: 'polity', e: 'wd:Q12544', agg: true, year: -50 });
      expect(selFromHash(`#sel=cliopatria${colon}Some%20Name,1200`)).toEqual({ kind: 'polity', e: 'cliopatria:Some%20Name', agg: false, year: 1200 });
    }
    expect(encodeSel(selFromHash('#sel=wd%3AQ244952%23P571'))).toEqual({ sel: 'wd:Q244952%23P571' });
  });

  it('reads only the first colon: a %3A in the local part belongs to the ID, and a bad value stays bad (#370)', () => {
    expect(selFromHash('#sel=test:a%3Ab')).toEqual({ kind: 'item', id: 'test:a%3Ab' });
    expect(selFromHash('#sel=test%3Aa%3Ab%23c')).toEqual({ kind: 'item', id: 'test:a%3Ab%23c' });
    for (const bad of ['wd%3A', 'wd%3AQ0', 'wd%3AP31', 'wd:Q1%3A', 'wd%3A%3AQ1', 'Wd%3AQ1', '%3AQ1', 'wd%253AQ1', 'wd%3AQ1,', 'wd%3AQ1,15.5']) {
      expect(selFromHash(`#sel=${bad}`), bad).toBeNull();
    }
  });

  it('writes # as %23 and round-trips every item ID', () => {
    expect(encodeSel({ kind: 'item', id: 'wd:Q244952#P571' })).toEqual({ sel: 'wd:Q244952%23P571' });
    const keys: SelKey[] = [
      { kind: 'item', id: 'wd:Q244952#P571' },
      { kind: 'item', id: 'wd:Q244952' },
      { kind: 'item', id: 'test:Caf%C3%A9' },
      { kind: 'item', id: 'noaa-eq:644' },
    ];
    for (const key of keys) expect(selFromHash(hashWith('#lang=it', encodeSel(key)))).toEqual(key);
    // The polity form is unchanged beside it.
    expect(encodeSel({ kind: 'polity', e: 'wd:Q153529', agg: true, year: 1500 })).toEqual({ sel: 'wd:Q153529,1500,agg' });
  });
});

describe('the whole view in one hash (AC-12, INV-1)', () => {
  it('uses a decades window in the browser tests that open with s=100', () => {
    expect(resolutionOf(100)).toBe('decades');
  });

  it('round-trips every key, and each reader sees only its own', () => {
    let hash = '#lang=it';
    hash = hashWith(hash, encodeCamera({ center: [10.25, 45.25], zoom: 5.6 }));
    hash = hashWithTime(hash, { t: 1450, span: 100 });
    hash = hashWith(hash, { p: 'flat', ...encodeSel({ kind: 'polity', e: 'wd:Q153529', agg: false, year: 1450 }) });
    expect(hash).toBe('#lang=it&c=10.25,45.25&z=5.6&t=1450&s=100&p=flat&sel=wd:Q153529,1450');
    expect(timeFromHash(hash)).toEqual({ t: 1450, span: 100 });
    expect(mapFromHash(hash)).toEqual({ center: [10.25, 45.25], zoom: 5.6, projection: 'flat' });
    expect(selFromHash(hash)).toEqual({ kind: 'polity', e: 'wd:Q153529', agg: false, year: 1450 });
    // A new camera leaves the date and window as they were, and a new date leaves the camera.
    const moved = hashWith(hash, encodeCamera({ center: [0, 0], zoom: 1 }));
    expect(timeFromHash(moved)).toEqual(timeFromHash(hash));
    const dated = hashWithTime(hash, { t: 1550, span: 20 });
    expect(mapFromHash(dated)).toEqual(mapFromHash(hash));
  });

  it('keeps every valid field when one is invalid', () => {
    const hash = '#t=abc&s=50&c=10,45&z=oops&p=flat&sel=nope&lang=it';
    expect(timeFromHash(hash)).toEqual({ t: DEFAULT_T, span: 50 });
    expect(mapFromHash(hash)).toEqual({ center: [10, 45], zoom: null, projection: 'flat' });
    expect(selFromHash(hash)).toBeNull();
  });
});

describe('p on load and on a hand edit (review round 3)', () => {
  it('follows a valid p', () => {
    expect(projectionEdit('', '#p=flat', 'globe')).toEqual({ projection: 'flat', write: false });
    expect(projectionEdit('#p=flat', '#p=globe', 'flat')).toEqual({ projection: 'globe', write: false });
  });

  it('turns an invalid p into the default and writes it, on load and on an edit alike', () => {
    expect(projectionEdit('', '#p=bogus', 'globe')).toEqual({ projection: 'globe', write: true });
    expect(projectionEdit('#p=flat', '#p=bogus', 'flat')).toEqual({ projection: 'globe', write: true });
  });

  it('writes a removed p back only when the hash had one', () => {
    expect(projectionEdit('#t=1500&p=flat', '#t=1500', 'flat')).toEqual({ projection: 'flat', write: true });
    expect(projectionEdit('#t=1500', '#t=1450', 'globe')).toEqual({ projection: 'globe', write: false });
    expect(projectionEdit('', '#t=1500', 'globe')).toEqual({ projection: 'globe', write: false });
  });
});
