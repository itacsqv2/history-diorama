import { expect, test } from '@playwright/test';

/**
 * Design 3.5: verify needs no network. Chromium runs with host-resolver rules that make every name but
 * localhost fail (playwright.config.ts), and the app serves the data that `npm run data:fixtures` built.
 */
test('external hosts do not resolve and the app requests only localhost', async ({ page }) => {
  const hosts = new Set<string>();
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol === 'http:' || url.protocol === 'https:') hosts.add(url.hostname);
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  const external = await page.evaluate(async () => {
    try {
      await fetch('https://www.wikidata.org/', { mode: 'no-cors', cache: 'no-store' });
      return 'reached';
    } catch {
      return 'failed';
    }
  });
  expect(external).toBe('failed');

  // The fixture build's output reached the app build (verify runs data:fixtures before e2e).
  const sources = await page.evaluate(async () => (await fetch('/data/sources.json')).json());
  expect(sources.records.map((r: { id: string }) => r.id)).toEqual(['src:cliopatria', 'src:naturalearth', 'src:noaa-ncei-earthquakes',
    'src:wikidata']);

  expect([...hosts].filter((h) => h !== 'localhost' && h !== '127.0.0.1')).toEqual(['www.wikidata.org']);
});
