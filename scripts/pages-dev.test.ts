import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { filesUnder, parseArgs } from './pages-dev.mjs';

describe('scripts/pages-dev.mjs', () => {
  it('reads its flags and refuses an unknown one', () => {
    expect(parseArgs([])).toEqual({ port: 4173, dist: 'app/dist', state: '.wrangler/state' });
    expect(parseArgs(['--port', '9000', '--dist', 'x', '--state', 'y'])).toEqual({ port: 9000, dist: 'x', state: 'y' });
    expect(() => parseArgs(['--account', 'a'])).toThrow(/unknown flag/);
  });

  it('lists files below a folder as slash keys in a stable order', () => {
    const root = mkdtempSync(join(tmpdir(), 'pages-dev-'));
    mkdirSync(join(root, 'b', 'c'), { recursive: true });
    writeFileSync(join(root, 'z.json'), '{}');
    writeFileSync(join(root, 'b', 'c', 'd.pmtiles'), 'x');
    writeFileSync(join(root, 'a.json'), '{}');
    expect(filesUnder(root)).toEqual(['a.json', 'b/c/d.pmtiles', 'z.json']);
  });
});
