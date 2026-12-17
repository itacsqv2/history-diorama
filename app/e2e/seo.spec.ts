import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };

/** Issue #208: head metadata follows the language, crawler files exist, no external request. */

const content = (page: Page, sel: string) => page.locator(`head meta[${sel}]`).getAttribute('content');

async function expectHead(page: Page, lang: 'en' | 'it') {
  const c = lang === 'en' ? en : it;
  const title = `${c['app.name']}: ${c['app.tagline']}`;
  await expect(page).toHaveTitle(title);
  expect(await content(page, 'name="description"')).toBe(c['app.description']);
  expect(await content(page, 'property="og:title"')).toBe(title);
  expect(await content(page, 'property="og:description"')).toBe(c['app.description']);
  expect(await content(page, 'property="og:locale"')).toBe(lang === 'en' ? 'en_GB' : 'it_IT');
  expect(await content(page, 'name="twitter:title"')).toBe(title);
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
}

test('head tags follow the language and the hash still restores the view', async ({ page }) => {
  const external: string[] = [];
  page.on('request', (r) => {
    if (!/^(http:\/\/localhost|data:|blob:)/.test(r.url())) external.push(r.url());
  });
  await page.goto('/#lang=it');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expectHead(page, 'it');

  await page.goto('/#lang=en');
  await expectHead(page, 'en');
  await page.evaluate(() => { window.location.hash = '#lang=it'; });
  await expectHead(page, 'it');
  expect(page.url()).toContain('lang=it');
  expect(external).toEqual([]);
});

test('the static head is the English set before any script runs', async ({ page }) => {
  const response = await page.request.get('/');
  const html = await response.text();
  expect(html).toContain(`<meta name="description" content="${en['app.description']}"`);
  expect(html).toContain('property="og:locale" content="en_GB"');
});

test('without DIORAMA_SITE_URL the build serves robots.txt with no Sitemap line and no sitemap.xml', async ({ page }) => {
  const robots = await page.request.get('/robots.txt');
  expect(robots.ok()).toBe(true);
  expect(await robots.text()).toBe('User-agent: *\nAllow: /\n');
  // The SPA fallback may answer 200 with index.html; what matters is that no sitemap document is served.
  const sitemap = await page.request.get('/sitemap.xml');
  expect(await sitemap.text()).not.toContain('<urlset');
});

for (const lang of ['en', 'it'] as const) {
  test(`credits show the no-tracking line (${lang})`, async ({ page }, info) => {
    const c = lang === 'en' ? en : it;
    await page.goto(`/#lang=${lang}`);
    await page.getByRole('banner').getByRole('button', { name: c['credits.open'] }).click();
    const line = page.getByTestId('credits-privacy');
    await expect(line).toBeVisible();
    await expect(line).toHaveText(c['credits.privacy']);
    await page.getByTestId('credits').screenshot({ path: `test-results/shots/seo-credits-${lang}-${info.project.name}.png` });
  });
}
