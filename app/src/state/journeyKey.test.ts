import { describe, expect, it } from 'vitest';
import { encodeJourney, journeyFromHash, MAX_JOURNEY_ID_LENGTH } from './journeyKey';

describe('j in the hash (#271)', () => {
  it('reads a path and its step', () => {
    expect(journeyFromHash('#t=1496&j=iberia-americas-asia-1494-1521.4&lang=it')).toEqual({ id: 'iberia-americas-asia-1494-1521', n: 4 });
    expect(journeyFromHash('#j=a.12')).toEqual({ id: 'a', n: 12 });
  });

  it('gives null for a missing key and for every malformed one', () => {
    for (const hash of ['', '#t=1500', '#j=', '#j=a', '#j=a.', '#j=a.0', '#j=a.01', '#j=a.100', '#j=a.1.2', '#j=A.1', '#j=a_b.1', '#j=-a.1', '#j=a-.1', '#j=a--b.1', '#j=a.x', '#j=.1', '#j=a%2F.1', '#j=../x.1']) {
      expect(journeyFromHash(hash), hash).toBeNull();
    }
  });

  it('caps the id length', () => {
    const longest = 'a'.repeat(MAX_JOURNEY_ID_LENGTH);
    expect(journeyFromHash(`#j=${longest}.1`)).toEqual({ id: longest, n: 1 });
    expect(journeyFromHash(`#j=${longest}a.1`)).toBeNull();
  });

  it('takes the first j when it is repeated, as every key does', () => {
    expect(journeyFromHash('#j=a.1&j=b.2')).toEqual({ id: 'a', n: 1 });
  });

  it('writes the key, or removes it', () => {
    expect(encodeJourney({ id: 'a-b', n: 3 })).toEqual({ j: 'a-b.3' });
    expect(encodeJourney(null)).toEqual({ j: null });
    expect(journeyFromHash(`#j=${encodeJourney({ id: 'a-b', n: 3 }).j}`)).toEqual({ id: 'a-b', n: 3 });
  });
});
