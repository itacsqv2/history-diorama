import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };

type Lang = 'en' | 'it';
const catalogues: Record<Lang, Record<string, string>> = { en, it };
const SHOTS = process.env.SHOTS_DIR ?? 'test-results/shots';

// 250 Ma, 700 Ma wide: the Cenozoic is out of reach, the Mesozoic and Paleozoic eras are bands.
const PHANEROZOIC_VIEW = `t=${2000 - 250e6}&s=700000000`;
// 4.3 Ga, 800 Ma wide: the Hadean (an eon, no era) and the Eoarchean.
const HADEAN_VIEW = `t=${2000 - 4.3e9}&s=800000000`;

const bar = (page: Page): Locator => page.getByTestId('timeline-geologic');
const slider = (page: Page): Locator => page.getByTestId('timeline-axis');
const band = (page: Page, id: string): Locator => page.getByTestId(`geo-${id}`);

async function valueNow(page: Page): Promise<number> {
  return Number(await slider(page).getAttribute('aria-valuenow'));
}

function hashView(page: Page): URLSearchParams {
  return new URLSearchParams(new URL(page.url()).hash.slice(1));
}

function shot(page: Page, info: TestInfo, name: string) {
  return page.screenshot({ path: `${SHOTS}/geologic-${name}-${info.project.name}.png` });
}

for (const lang of ['en', 'it'] as const) {
  test(`shows the eras with Macrostrat's colours and ages in the language, and a click jumps (${lang})`, async ({ page }, info) => {
    const c = catalogues[lang];
    await page.goto(`/#lang=${lang}&${PHANEROZOIC_VIEW}`);
    await expect(bar(page)).toBeVisible();
    await expect(bar(page)).toHaveAttribute('aria-label', c['timeline.geologic']!);
    await expect(bar(page)).toHaveAttribute('data-rank', 'era');

    const mesozoic = band(page, 'gts:era:mesozoic');
    const name = lang === 'it' ? 'Mesozoico' : 'Mesozoic';
    const ages = lang === 'it' ? 'da 251,902 Ma a 66 Ma' : '251.902 Ma to 66 Ma';
    await expect(mesozoic).toHaveAttribute('aria-label', new RegExp(`^${name}, ${ages}`));
    await expect(mesozoic).toHaveText(name);
    expect(await mesozoic.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(103, 197, 202)'); // #67C5CA, as served

    await shot(page, info, lang);
    await mesozoic.click();
    // The middle of 251.902 to 66 Ma, in astronomical years; the URL follows the view a moment later.
    await expect.poll(() => valueNow(page)).toBeCloseTo(2000 - (251.902e6 + 66e6) / 2, -2);
    await expect.poll(() => Number(hashView(page).get('s'))).toBeCloseTo((251.902e6 - 66e6) * 1.25, -4);
    await expect.poll(() => hashView(page).get('lang')).toBe(lang);
  });
}

/** The ages in Ma of an English band label, "Name, 538.8 Ma to 251.902 Ma. Go to ...". */
function agesOf(label: string): { b: number; t: number } {
  const m = /, ([\d.]+) (Ga|Ma|ka) to ([\d.]+) (Ga|Ma|ka)\./.exec(label);
  if (!m) throw new Error(`no ages in ${label}`);
  const ma = (v: string, unit: string) => Number(v) * (unit === 'Ga' ? 1000 : unit === 'ka' ? 0.001 : 1);
  return { b: ma(m[1]!, m[2]!), t: ma(m[3]!, m[4]!) };
}

/** Presses `key` on the band focused now and checks the jump: the needle at the band's middle, the window a quarter wider. */
async function expectJumpTo(page: Page, key: 'Enter' | 'Space') {
  const label = (await page.locator(':focus').getAttribute('aria-label')) ?? '';
  const { b, t } = agesOf(label);
  await page.keyboard.press(key);
  await expect.poll(() => valueNow(page)).toBeCloseTo(2000 - ((b + t) / 2) * 1e6, -3);
  await expect.poll(() => Number(hashView(page).get('s'))).toBeCloseTo((b - t) * 1e6 * 1.25, -5);
  // The bands re-lay out, maybe at a finer rank; focus is on the band that holds the new date, not lost.
  const focused = page.locator(':focus');
  await expect(bar(page).locator(':focus')).toHaveCount(1);
  expect(await focused.getAttribute('data-testid')).toMatch(/^geo-gts:/);
  const now = agesOf((await focused.getAttribute('aria-label')) ?? '');
  const age = (2000 - (await valueNow(page))) / 1e6;
  expect(now.b).toBeGreaterThan(age - 1e-6);
  expect(now.t).toBeLessThanOrEqual(age + 1e-6);
}

test('is keyboard operable: Tab reaches the bands in order, Enter and Space jump (AC-16)', async ({ page }) => {
  await page.goto(`/#lang=en&${PHANEROZOIC_VIEW}`);
  await slider(page).focus();
  const buttons = bar(page).getByRole('button');
  await expect.poll(() => buttons.count()).toBeGreaterThanOrEqual(2); // the scale loads after the page
  await page.keyboard.press('Tab');
  await expect(buttons.first()).toBeFocused();
  await expectJumpTo(page, 'Enter');
  await slider(page).focus();
  await page.keyboard.press('Tab');
  await expect(buttons.first()).toBeFocused();
  await expectJumpTo(page, 'Space');
});

for (const lang of ['en', 'it'] as const) {
  test(`draws the Hadean from the Cosmos end and says so (${lang})`, async ({ page }, info) => {
    const c = catalogues[lang];
    await page.goto(`/#lang=${lang}&${HADEAN_VIEW}`);
    const hadean = band(page, 'gts:eon:hadean');
    await expect(hadean).toBeVisible();
    await expect(hadean).toHaveText(lang === 'it' ? 'Adeano' : 'Hadean');
    expect(await hadean.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(174, 2, 126)'); // ICS #AE027E
    const label = (await hadean.getAttribute('aria-label')) ?? '';
    expect(label).toContain(lang === 'it' ? 'da 4,567 Ga a 4,031 Ga' : '4.567 Ga to 4.031 Ga');
    expect(label).toContain(lang === 'it' ? '4,54 Ga' : '4.54 Ga');
    expect(await hadean.getAttribute('title')).toBe(
      c['timeline.geologicHadean']!.replace('{ics}', lang === 'it' ? '4,567 Ga' : '4.567 Ga').replace('{start}', lang === 'it' ? '4,54 Ga' : '4.54 Ga'),
    );
    // It starts where the Cosmos range ends: the Eoarchean era follows it with no gap.
    const h = (await hadean.boundingBox())!;
    const e = (await band(page, 'gts:era:eoarchean').boundingBox())!;
    expect(Math.abs(h.x + h.width - e.x)).toBeLessThan(1.5);
    await shot(page, info, `hadean-${lang}`);
  });
}

test('is absent while the window holds no geologic time and returns with it', async ({ page }) => {
  await page.goto('/#lang=en&t=1500&s=200');
  await expect(slider(page)).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await page.goto(`/#lang=en&${PHANEROZOIC_VIEW}`);
  await expect(bar(page)).toBeVisible();
});

test('is absent, without an error, when the scale file is missing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/data/geologic-scale.json', (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto(`/#lang=en&${PHANEROZOIC_VIEW}`);
  await expect(slider(page)).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('has no serious accessibility violations, and no band is smaller than 24 px', async ({ page }) => {
  await page.goto(`/#lang=en&${PHANEROZOIC_VIEW}`);
  await expect(bar(page)).toBeVisible();
  const { violations } = await new AxeBuilder({ page })
    .include('[data-testid="timeline-geologic"]')
    .options({ rules: { 'target-size': { enabled: true } } })
    .analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
  for (const box of await bar(page).getByRole('button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))) {
    expect(box).toBeGreaterThanOrEqual(24);
  }
});
