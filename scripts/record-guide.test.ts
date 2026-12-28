import { describe, expect, it } from 'vitest';
import { buildVtt, CUES, vttTime } from './record-guide.mjs';

/** The guide's captions are timed from the recording's scene marks (scripts/record-guide.mjs). */
describe('the guide captions', () => {
  const marks = Object.fromEntries(CUES.map((c, i) => [c.id, i * 5]));

  it('writes WebVTT times', () => {
    expect(vttTime(0)).toBe('00:00:00.000');
    expect(vttTime(75.5)).toBe('00:01:15.500');
    expect(vttTime(3725.0004)).toBe('01:02:05.000');
  });

  it('gives every step one cue in each language, from its mark to just before the next', () => {
    for (const lang of ['it', 'en'] as const) {
      const vtt = buildVtt(lang, marks, CUES.length * 5);
      expect(vtt.startsWith('WEBVTT\n\n1\n00:00:00.000 --> 00:00:04.800\n')).toBe(true);
      const cues = vtt.trim().split('\n\n').slice(1);
      expect(cues).toHaveLength(CUES.length);
      expect(cues.at(-1)).toContain(`${vttTime((CUES.length - 1) * 5)} --> ${vttTime(CUES.length * 5)}`);
      CUES.forEach((c, i) => expect(cues[i]).toContain(c[lang]));
    }
    expect(CUES.every((c) => c.it.length > 0 && c.en.length > 0 && c.it !== c.en)).toBe(true);
  });

  it('refuses a run that missed a step or went back in time', () => {
    const missing = { ...marks };
    delete missing.play;
    expect(() => buildVtt('it', missing, 100)).toThrow('no mark for the cue "play"');
    expect(() => buildVtt('it', { ...marks, borders: 1 }, 100)).toThrow('starts before');
  });
});
