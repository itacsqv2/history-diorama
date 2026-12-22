import { describe, expect, it } from 'vitest';

/**
 * The Git integration builds the Pages project from `wrangler.toml`, so production and preview must read the published
 * data version, never the fixtures' `test`, and must keep the R2 binding (non-inheritable keys are not inherited).
 */
type Config = { vars: Record<string, unknown>; r2_buckets: { binding: string; bucket_name: string; jurisdiction?: string }[] };

async function configFor(env?: string): Promise<Config> {
  const { unstable_readConfig } = await import('wrangler');
  return unstable_readConfig({ config: 'wrangler.toml', env }) as unknown as Config;
}

describe('wrangler.toml', () => {
  for (const env of [undefined, 'production', 'preview']) {
    it(`binds DATA to diorama-bucket in the EU jurisdiction (${env ?? 'local'})`, async () => {
      const { r2_buckets } = await configFor(env);
      expect(r2_buckets).toEqual([expect.objectContaining({ binding: 'DATA', bucket_name: 'diorama-bucket', jurisdiction: 'eu' })]);
    }, 60_000);
  }

  it('reads the fixtures locally and the published data in production and preview', async () => {
    expect((await configFor()).vars.DATA_VERSION).toBe('test');
    for (const env of ['production', 'preview']) {
      const version = (await configFor(env)).vars.DATA_VERSION;
      // A date, or a date and the short suffix of a second snapshot of the same day (refresh --suffix, #313).
      expect(version, env).toMatch(/^\d{4}-\d{2}-\d{2}[a-z0-9]{0,4}$/);
      expect(version, env).not.toBe('test');
    }
  }, 60_000);
});
