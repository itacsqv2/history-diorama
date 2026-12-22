import { describe, expect, it, vi } from 'vitest';
import { markup } from '../panels/testing';
import { LazyChunk } from './LazyChunk';

/**
 * A boundary runs only in the browser: `app/e2e/first-fossils.spec.ts` blocks the chunks and checks the page stays. These tests pin
 * what server rendering can show: the wait for the chunk, and that the fallback is not shown before a failure.
 */
describe('LazyChunk', () => {
  it('starts one import and shows the pending content, not the fallback output, while the chunk loads', () => {
    const load = vi.fn(() => new Promise<never>(() => {}));
    const fallback = vi.fn(() => <p data-state="failed" />);
    const html = markup('en', <LazyChunk load={load} props={{}} pending={<p data-state="pending" />} fallback={fallback} />);
    expect(html).toBe('<p data-state="pending"></p>');
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
