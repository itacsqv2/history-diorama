import { describe, expect, it } from 'vitest';
import { indexFiles, SHARDS, shardOf } from './dataIndex';

describe('the index files', () => {
  it('puts a path in a fixed file, so the publisher and the Function agree across releases', () => {
    // Changing these values makes every published index unreadable.
    expect(['sources.json', 'media/p.webp', 'polities/caf\u00e9.json'].map(shardOf)).toEqual(['9d', '10', 'c5']);
  });

  it('always writes 256 files and lists every path once, in the file of its hash', () => {
    const paths = Array.from({ length: 14_277 }, (_, i) => `events/details/e${i}.json`);
    const files = indexFiles('v1', Object.fromEntries(paths.map((p) => [p, `v/v0/${p}`])));
    expect(files).toHaveLength(SHARDS);
    expect(files[0]!.key).toBe('index/v1/00.json');
    expect(files.at(-1)!.key).toBe('index/v1/ff.json');
    const seen = files.flatMap(({ key, text }) =>
      Object.entries(JSON.parse(text) as Record<string, string>).map(([path, target]) => {
        expect(key).toBe(`index/v1/${shardOf(path)}.json`);
        expect(target).toBe(`v/v0/${path}`);
        return path;
      }),
    );
    expect(seen.sort()).toEqual([...paths].sort());
    // About 56 paths a file: no file may grow to a size that costs real CPU time.
    expect(Math.max(...files.map((f) => Object.keys(JSON.parse(f.text)).length))).toBeLessThan(150);
    expect(indexFiles('v1', {}).every((f) => f.text === '{}')).toBe(true);
  });
});
