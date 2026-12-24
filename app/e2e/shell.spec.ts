import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };

type Lang = 'en' | 'it';
type Catalogue = Record<string, string>;

const catalogues: Record<Lang, Catalogue> = { en, it };
const CATALOGUE_CHUNK = /\/assets\/(en|it)-[\w-]+\.js$/;

/** Built catalogue chunks are `assets/en-<hash>.js` and `assets/it-<hash>.js`. */
function catalogueRequests(page: Page): Set<Lang> {
  const seen = new Set<Lang>();
  page.on('request', (req) => {
    const m = CATALOGUE_CHUNK.exec(new URL(req.url()).pathname);
    if (m) seen.add(m[1] as Lang);
  });
  return seen;
}

async function expectLanguage(page: Page, lang: Lang) {
  const c = catalogues[lang];
  await expect(page.locator('html')).toHaveAttribute('lang', lang);
  await expect(page.getByRole('group', { name: c['lang.switch'] })).toBeVisible();
  await expect(page.getByTestId(`lang-${lang}`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('main', { name: c['map.label'] })).toBeVisible();
  await expect(page.getByRole('region', { name: c['timeline.label'] })).toBeVisible();
  await expect(page.getByRole('complementary', { name: c['panel.handle'] })).toBeAttached();
  await expect(page.getByRole('heading', { name: c['panel.here'], includeHidden: true })).toBeAttached();
  await expect(page.getByRole('heading', { name: c['panel.meanwhile'], includeHidden: true })).toBeAttached();
}

/** PRD-PLT-04: no serious or critical axe violation on the frame. */
async function expectNoSeriousA11yViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
  expect(serious).toEqual([]);
}

function shot(page: Page, info: TestInfo, name: string) {
  return page.screenshot({ path: `test-results/shots/shell-${name}-${info.project.name}.png` });
}

test.describe('browser in Italian (AC-33)', () => {
  test.use({ locale: 'it-IT' });

  test('opens in Italian, writes lang to the hash and loads only the Italian catalogue', async ({ page }, info) => {
    const loaded = catalogueRequests(page);
    await page.goto('/');
    await expectLanguage(page, 'it');
    await expect(page).toHaveURL(/#lang=it$/);
    expect([...loaded]).toEqual(['it']);
    await expectNoSeriousA11yViolations(page);
    await shot(page, info, 'it');
  });

  test('an unknown lang in the URL falls back to the browser', async ({ page }) => {
    await page.goto('/#t=1500&lang=fr');
    await expectLanguage(page, 'it');
    await expect(page).toHaveURL(/#t=1500&lang=it$/);
  });
});

test.describe('browser in English (AC-33)', () => {
  test.use({ locale: 'en-US' });

  test('opens in English and loads only the English catalogue', async ({ page }, info) => {
    const loaded = catalogueRequests(page);
    await page.goto('/');
    await expectLanguage(page, 'en');
    await expect(page).toHaveURL(/#lang=en$/);
    expect([...loaded]).toEqual(['en']);
    await expectNoSeriousA11yViolations(page);
    await shot(page, info, 'en');
  });

  test('lang in the URL wins over the browser', async ({ page }) => {
    await page.goto('/#lang=it');
    await expectLanguage(page, 'it');
  });

  test('the switch changes language without a reload and keeps other hash keys', async ({ page }) => {
    const loaded = catalogueRequests(page);
    await page.goto('/#t=1500&lang=en&z=3');
    await expectLanguage(page, 'en');
    await page.evaluate(() => Object.assign(window, { __noReload: true }));

    await page.getByTestId('lang-it').click();
    await expectLanguage(page, 'it');
    await expect(page).toHaveURL(/#t=1500&lang=it&z=3$/);
    expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
    expect([...loaded].sort()).toEqual(['en', 'it']);

    await page.getByTestId('lang-en').click();
    await expectLanguage(page, 'en');
    await expect(page).toHaveURL(/#t=1500&lang=en&z=3$/);
    expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
  });

  test('editing lang in the hash switches the language; an invalid edit is rewritten', async ({ page }) => {
    await page.goto('/#lang=en');
    await expectLanguage(page, 'en');
    await page.evaluate(() => { window.location.hash = '#lang=it'; });
    await expectLanguage(page, 'it');
    await page.evaluate(() => { window.location.hash = '#t=1500&lang=fr'; });
    // The edit moves the date from the opening one (#330), so the app writes the window too, up to 150 ms later.
    await expect(page).toHaveURL(/#t=1500&lang=it&s=200$/);
    // This edit keeps the date and window on screen, so only `lang` goes back.
    await page.evaluate(() => { window.location.hash = '#t=1500'; });
    await expect(page).toHaveURL(/#t=1500&lang=it$/);
    await expectLanguage(page, 'it');
  });

  test('a failed switch keeps the language and the URL, and reports the error', async ({ page }) => {
    await page.goto('/#t=1500&lang=en');
    await expectLanguage(page, 'en');
    await page.route((url) => /\/assets\/it-[\w-]+\.js$/.test(url.pathname), (route) => route.abort());
    const reported = page.waitForEvent('console', (m) => m.type() === 'error' && m.text().includes('"it" catalogue'));

    await page.getByTestId('lang-it').click();
    await reported;
    await expectLanguage(page, 'en');
    await expect(page).toHaveURL(/#t=1500&lang=en$/);
  });

  test('a failed hash edit puts the shown language back into the URL', async ({ page }) => {
    await page.goto('/#lang=en');
    await expectLanguage(page, 'en');
    await page.route((url) => /\/assets\/it-[\w-]+\.js$/.test(url.pathname), (route) => route.abort());
    const reported = page.waitForEvent('console', (m) => m.type() === 'error' && m.text().includes('"it" catalogue'));

    await page.evaluate(() => { window.location.hash = '#lang=it'; });
    await reported;
    await expect(page).toHaveURL(/#lang=en$/);
    await expectLanguage(page, 'en');
  });
});

test.describe('phone bottom sheet (design 2)', () => {
  for (const lang of ['en', 'it'] as const) {
    test(`has a labelled handle and keeps the timeline visible (${lang})`, async ({ page }, info) => {
      test.skip(info.project.name !== 'mobile', 'the bottom sheet is the phone layout');
      const c = catalogues[lang];
      await page.goto(`/#lang=${lang}`);
      const handle = page.getByRole('button', { name: c['panel.handle'] });
      const timeline = page.getByRole('region', { name: c['timeline.label'] });

      await expect(handle).toBeVisible();
      await expect(handle).toHaveAttribute('aria-expanded', 'false');
      const sign = () => handle.evaluate((el) => getComputedStyle(el, '::after').content);
      expect(await sign(), 'no +/- sign on the sheet handle, closed').toBe('none');
      await expect(page.getByRole('heading', { name: c['panel.here'] })).toBeHidden();
      await expect(timeline).toBeInViewport();

      await handle.click();
      await expect(handle).toHaveAttribute('aria-expanded', 'true');
      expect(await sign(), 'no lone minus under the label when the sheet is open').toBe('none');
      await expect(page.getByRole('heading', { name: c['panel.here'] })).toBeVisible();
      await expect(page.getByRole('heading', { name: c['panel.meanwhile'] })).toBeVisible();
      await expect(timeline).toBeInViewport();
      await expectNoSeriousA11yViolations(page);
      await shot(page, info, `${lang}-sheet-open`);
    });
  }
});

test.describe('desktop context panel (PRD-NAV-01, lead decision on #37)', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(info.project.name === 'mobile', 'desktop layout');
  });

  const area = (page: Page, testId: string) =>
    page.getByTestId(testId).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height, right: r.right, share: (r.width * r.height) / (innerWidth * innerHeight) };
    });

  test('starts collapsed to a visible handle, and the map covers at least 75% of the screen', async ({ page }, info) => {
    await page.goto('/#lang=en');
    const handle = page.getByTestId('panel-toggle');
    await expect(handle).toBeVisible();
    await expect(handle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('heading', { name: catalogues.en['panel.here'] })).toBeHidden();
    await expect(page.getByTestId('map-canvas')).toBeVisible();
    expect(page.viewportSize()).toEqual({ width: 1440, height: 900 });
    const map = await area(page, 'map-canvas');
    expect(map.share, `map share ${map.share.toFixed(3)}`).toBeGreaterThanOrEqual(0.75);
    await shot(page, info, 'en-panel-closed');
  });

  test('opened from its handle, the panel sits beside the map, not over it', async ({ page }, info) => {
    await page.goto('/#lang=en');
    await expect(page.getByTestId('map-canvas')).toBeVisible();
    await page.getByTestId('panel-toggle').click();
    await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('heading', { name: catalogues.en['panel.here'] })).toBeVisible();
    const panelLeft = await page.locator('.panel').evaluate((el) => el.getBoundingClientRect().left);
    // The map viewport (and MapLibre's canvas, which follows its container) ends before the panel.
    await expect.poll(async () => (await area(page, 'map-canvas')).right).toBeLessThanOrEqual(panelLeft);
    await page.waitForFunction(() => {
      const map = window.__map as unknown as { getCanvas(): HTMLCanvasElement } | undefined;
      const c = map?.getCanvas();
      return !!c && Math.abs(c.getBoundingClientRect().width - c.parentElement!.parentElement!.getBoundingClientRect().width) < 2;
    });
    await expectNoSeriousA11yViolations(page);
    await shot(page, info, 'en-panel-open');

    await page.getByTestId('panel-toggle').click();
    await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(async () => (await area(page, 'map-canvas')).share).toBeGreaterThanOrEqual(0.75);
  });
});

test('when the catalogue cannot load, a two-language notice offers a retry that works', async ({ page }, info) => {
  await page.route((url) => CATALOGUE_CHUNK.test(url.pathname), (route) => route.abort());
  await page.goto('/#lang=it');
  const notice = page.locator('#boot-error');
  await expect(notice).toBeVisible();
  await expect(notice.locator('p[lang="en"]')).toBeVisible();
  await expect(notice.locator('p[lang="it"]')).toBeVisible();
  await shot(page, info, 'load-failed');

  await page.unrouteAll();
  await page.getByRole('button', { name: /Retry/ }).click();
  await expectLanguage(page, 'it');
  await expect(notice).toHaveCount(0);
});
