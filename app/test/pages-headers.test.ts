import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import config from '../../vercel.json';

/**
 * #277: `app/public/_headers` gives Cloudflare Pages the headers of `vercel.json` on static files. Vercel stays live
 * until the switch, so the two must not drift. `/data/*` is the Function's (#274); `vercel.json` rules for it are
 * left out of the comparison.
 */

type Rule = { pattern: string; headers: [string, string][] };

/** Parses a `_headers` file: an unindented line opens a rule, indented `Name: value` lines belong to it. */
function parseHeaders(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: [] });
      continue;
    }
    const rule = rules.at(-1);
    if (!rule) throw new Error(`header line before any rule: ${line}`);
    const colon = line.indexOf(':');
    rule.headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }
  return rules;
}

/** The Pages pattern for a `vercel.json` source, for the subset this repository uses: `(.*)` and `\.`. */
function pagesPattern(source: string): string {
  return source.replaceAll('(.*)', '*').replaceAll('\\.', '.');
}

const text = readFileSync(join(import.meta.dirname, '..', 'public', '_headers'), 'utf8');
const pages = parseHeaders(text);

describe('app/public/_headers', () => {
  it('has the headers of vercel.json for every rule outside /data/, in the same order', () => {
    const expected = config.headers
      .filter((rule) => !rule.source.startsWith('/data/'))
      .map((rule) => ({ pattern: pagesPattern(rule.source), headers: rule.headers.map((h) => [h.key, h.value]) }));
    expect(pages).toEqual(expected);
  });

  it('sets nothing for /data/*, which the Pages Function answers itself', () => {
    expect(pages.filter((rule) => rule.pattern.startsWith('/data'))).toEqual([]);
  });

  it('fails the comparison when a value drifts', () => {
    const drifted = parseHeaders(text.replace('nosniff', 'sniff'));
    expect(drifted).not.toEqual(pages);
  });

  it('stays inside the Pages limits: 100 rules, 2,000 characters a line, one splat a pattern, absolute paths', () => {
    expect(pages.length).toBeLessThanOrEqual(100);
    const lines = text.split(/\r?\n/);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(2000);
    for (const rule of pages) {
      expect(rule.pattern.startsWith('/')).toBe(true);
      expect(rule.pattern.split('*').length - 1).toBeLessThanOrEqual(1);
      expect(rule.headers.length).toBeGreaterThan(0);
    }
  });

  it('comes with a 404.html, or Pages answers a missing code file with index.html and status 200 (#354)', () => {
    const page = readFileSync(join(import.meta.dirname, '..', 'public', '404.html'), 'utf8');
    expect(page).toContain('<!doctype html>');
    expect(page).not.toContain('<script');
  });

  it('parses the Pages block syntax: comments, blank lines, and a value that holds colons', () => {
    expect(parseHeaders('# c\n/a\n  X-A: b: c\n\n/b\n  Y: 1\n')).toEqual([
      { pattern: '/a', headers: [['X-A', 'b: c']] },
      { pattern: '/b', headers: [['Y', '1']] },
    ]);
  });
});
