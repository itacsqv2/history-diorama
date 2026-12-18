import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FILE_SCHEMAS, type FileName } from './index';
import { validateFile } from './validate';

/** The deep-time files (#252). `pipeline/tests/test_schema_files.py` reads the same fixtures and must report the same error kinds. */
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'files');
const read = <T>(...parts: string[]): T => JSON.parse(readFileSync(join(dir, ...parts), 'utf8')) as T;
const list = (sub: string) => readdirSync(join(dir, sub)).filter((f) => f.endsWith('.json')).sort();
type Valid = { name: FileName; document: unknown };
type Invalid = Valid & { expect: string[] };

describe('deep-time file fixtures', () => {
  it('every file schema has a valid fixture', () => {
    expect([...new Set(list('valid').map((f) => read<Valid>('valid', f).name))].sort()).toEqual(Object.keys(FILE_SCHEMAS).sort());
  });

  it('every file schema has invalid fixtures', () => {
    const names = new Set(list('invalid').map((f) => read<Invalid>('invalid', f).name));
    expect([...names].sort()).toEqual(Object.keys(FILE_SCHEMAS).sort());
  });

  it.each(list('valid'))('valid/%s passes', (f) => {
    const { name, document } = read<Valid>('valid', f);
    expect(validateFile(name, document)).toEqual([]);
  });

  it.each(list('invalid'))('invalid/%s fails with its expected error kinds', (f) => {
    const c = read<Invalid>('invalid', f);
    expect([...new Set(validateFile(c.name, c.document).map((e) => e.kind))].sort()).toEqual(c.expect);
  });

  it('a code check points at the field', () => {
    const c = read<Invalid>('invalid', 'cosmos-image-link-http.json');
    expect(validateFile(c.name, c.document).map((e) => [e.kind, e.path])).toEqual([['url-not-https', '/images/0/sourceUrl']]);
    const o = read<Invalid>('invalid', 'paleo-index-slices-out-of-order.json');
    expect(validateFile(o.name, o.document).map((e) => [e.kind, e.path])).toEqual([['file-order', '/slices/1'], ['file-order', '/slices/2']]);
  });
});
