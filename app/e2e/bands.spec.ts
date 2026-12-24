import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRegionDensity } from '../src/data/regionDensity';
import { parseRegionLinks } from '../src/data/regionLinks';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { eventsBetween, linksInWindow, pinsInWindow, verifiedLinks, verifiedPins } from '../src/panels/lists/bandGeometry';
import { REGION_KEYS } from '../src/panels/lists/regionKeys';
import { listsFilled, openPanel } from './lists-helpers';
import { mapIdle, pageErrors, REGION_DENSITY_PATH, shot } from './map-helpers';

/**
 * Issue #272, PR 2 (the region bands): at the top of the sheet, one strip per region on the timeline's window, with a needle
 * at the date, the events in view as a number, and the two lists kept below. The strips read `events/density-regions.json`,
 * which the page fetches the first time the sheet opens. The expected numbers below are computed from the built file itself.
 */

const REGIONS = Object.keys(REGION_KEYS);
const FILE = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'public', 'data', REGION_DENSITY_PATH), 'utf8'));
const DENSITY = parseRegionDensity(FILE, REGIONS)!;
const LINKS = parseRegionLinks(JSON.parse(readFileSync(join(import.meta.dirname, '..', 'public', 'data', 'events/region-links.json'), 'utf8')), REGIONS)!;
const hash = (lang: 'en' | 'it', t = 1500, span = 200) => `/#lang=${lang}&t=${t}&s=${span}&c=10,48&z=2`;

/** The events the number counts: the cells inside the window the strips show, `t` ± span / 2, and never fewer than the pins shown. */
function expectedInView(region: string, t: number, span: number): number {
  const inView = eventsBetween(DENSITY.get(region) ?? [], t - span / 2, t + span / 2);
  const pins = pinsInWindow(LINKS.pins.get(region) ?? [], t - span / 2, t + span / 2).length;
  return Math.max(Math.round(inView.certain + inView.estimate), pins);
}

async function open(page: Page, url: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(url);
  await mapIdle(page);
}

/** On a phone the strips start folded behind their heading (#293): unfolds them. A wide screen has nothing to unfold. */
async function unfold(page: Page): Promise<void> {
  // The bands appear once the density file has arrived; on a phone they are folded then.
  await expect(page.getByTestId('bands')).toBeVisible();
  const fold = page.getByTestId('bands-fold');
  if ((await fold.count()) === 0) return;
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="panel"]').options({ rules: { 'target-size': { enabled: true } } }).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  const c = cat as Record<string, string>;

  test(`at 1500 the sheet starts with ten region strips and the numbers of the built file, and the two lists stay below (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, hash(lang));
    await openPanel(page);
    await expect(page.getByTestId('bands')).toBeVisible();
    await expect(page.locator('#bands-heading')).toHaveText(c['panel.bands']!);
    await unfold(page);
    const narrow = info.project.name === 'mobile';
    const rows = page.getByTestId('band-row');
    await expect(rows).toHaveCount(10);
    for (const region of REGIONS) {
      const row = page.locator(`[data-testid="band-row"][data-region="${region}"]`);
      const full = c[REGION_KEYS[region as keyof typeof REGION_KEYS]]!;
      // A phone shows a short name; the full name is the title and the accessible name.
      if (narrow) {
        await expect(row.locator('.band-name-button')).toHaveAttribute('title', full);
        await expect(row.locator('.band-name .visually-hidden')).toContainText(full);
        await expect(row.getByTestId('band-short')).toHaveText(c[`region.short.${region}`]!);
      } else {
        await expect(row.locator('.band-name')).toHaveText(full);
      }
      await expect(row).toHaveAttribute('data-count', String(expectedInView(region, 1500, 200)));
    }
    // The strips are drawn: some region has bars at 1500, and every row has its needle on the date.
    await expect(page.locator('[data-testid="band-row"] .band-certain, [data-testid="band-row"] .band-estimate').first()).toBeAttached();
    await expect(page.locator('[data-testid="band-row"] .band-needle')).toHaveCount(10);
    await expect(page.getByTestId('band-legend')).toContainText(c[narrow ? 'bands.certain.short' : 'bands.certain']!);
    await expect(page.getByTestId('band-legend')).toContainText(c[narrow ? 'bands.estimate.short' : 'bands.estimate']!);
    // The numbers are text for a screen reader too, in words.
    const europe = page.locator('[data-testid="band-row"][data-region="europe"] .band-count .visually-hidden');
    // Large numbers carry the language's thousands separator: compare the digits.
    await expect.poll(async () => ((await europe.textContent()) ?? '').replace(/[.,\u00a0\u202f]/g, '')).toContain(String(expectedInView('europe', 1500, 200)));
    // The lists stay below the bands, never removed.
    await listsFilled(page);
    const order = await page.evaluate(() => {
      const bands = document.querySelector('[data-testid="bands"]');
      const here = document.querySelector('[data-testid="panel-here"]');
      return !!bands && !!here && !!(bands.compareDocumentPosition(here) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
    // The region of "Here" is marked, and it is the one the panel names.
    const marked = page.locator('[data-testid="band-row"].band-row-here');
    await expect(marked).toHaveCount(1);
    await expect(marked.locator('.band-name')).toHaveText(new RegExp((await page.getByTestId('list-here-area').innerText()).trim()));
    await axe(page);
    expect(errors).toEqual([]);
    await shot(page, info, `bands-${lang}`);
  });

  test(`the strips follow the timeline: another date and window move the numbers and the bars (${lang})`, async ({ page }) => {
    await open(page, hash(lang));
    await openPanel(page);
    await unfold(page);
    await expect(page.getByTestId('band-row')).toHaveCount(10);
    const before = await page.locator('[data-testid="band-row"][data-region="europe"] svg').innerHTML();
    await page.evaluate(() => { window.location.hash = '#lang=en&t=1800&s=400&c=10,48&z=2'; });
    await expect(page.locator('[data-testid="band-row"][data-region="europe"]')).toHaveAttribute('data-count', String(expectedInView('europe', 1800, 400)));
    expect(await page.locator('[data-testid="band-row"][data-region="europe"] svg').innerHTML()).not.toBe(before);
  });
}

test('the density file is fetched when the sheet first opens, once, and never by a visit that does not open it (#272)', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith(`/data/${REGION_DENSITY_PATH}`)) requests.push(r.url());
  });
  await open(page, hash('en'));
  await page.waitForTimeout(500);
  expect(requests).toHaveLength(0);
  await openPanel(page);
  await unfold(page);
  await expect(page.getByTestId('band-row')).toHaveCount(10);
  await page.getByTestId('panel-toggle').click();
  await openPanel(page);
  expect(requests).toHaveLength(1);
});

test('without the density file the sheet shows no bands, warns once, and the lists work as before (#272)', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'warning' && m.text().includes('region density unavailable')) warnings.push(m.text());
  });
  await page.route(`**/data/${REGION_DENSITY_PATH}`, (route) => route.fulfill({ status: 500, body: 'test failure' }));
  await open(page, hash('en'));
  await openPanel(page);
  await listsFilled(page);
  await expect(page.getByTestId('bands')).toHaveCount(0);
  await expect.poll(() => warnings.length).toBe(1);
  await page.waitForTimeout(500);
  expect(warnings).toHaveLength(1);
});

test('with events off, and before 3400 BCE, the sheet has no bands (#272)', async ({ page }) => {
  await open(page, '/#lang=en&t=1500&s=200&l=-events&c=10,48&z=2');
  await openPanel(page);
  await expect(page.getByTestId('list-here-off')).toBeVisible();
  await expect(page.getByTestId('bands')).toHaveCount(0);
  await open(page, `/#lang=en&t=${2000 - 270e6}&s=20000000&c=45,30&z=2&l=life`);
  await openPanel(page);
  await expect(page.getByTestId('panel-deep')).toBeVisible();
  await expect(page.getByTestId('bands')).toHaveCount(0);
});

for (const lang of ['en', 'it'] as const) {
  const c = (lang === 'en' ? en : it) as Record<string, string>;

  test(`on a phone at 390x844 the first event row is on screen with the strips folded, and the strips unfold compact (${lang}, #293)`, async ({ page }, info) => {
    test.skip(info.project.name !== 'mobile', 'the phone layout');
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, hash(lang));
    await openPanel(page);
    await listsFilled(page);
    const fold = page.getByTestId('bands-fold');
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('band-row')).toHaveCount(0);
    // The first event row, now of "Meanwhile", which leads the panel's lists (owner's request), is fully inside the
    // sheet's body, with no scroll.
    const first = page.getByTestId('list-meanwhile').getByTestId('list-row').first();
    const box = await first.boundingBox();
    const body = await page.locator('.panel-body').boundingBox();
    expect(await page.locator('.panel-body').evaluate((el) => el.scrollTop)).toBe(0);
    expect(box!.y).toBeGreaterThanOrEqual(body!.y);
    expect(box!.y + box!.height).toBeLessThanOrEqual(body!.y + body!.height);
    await shot(page, info, `bands-folded-${lang}`);

    await fold.click();
    const rows = page.getByTestId('band-row');
    await expect(rows).toHaveCount(10);
    for (const h of await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))) {
      expect(h).toBeGreaterThanOrEqual(24);
      expect(h).toBeLessThanOrEqual(26);
    }
    // One line each: the short name, and the legend.
    for (const h of await page.locator('.band-name [data-testid="band-short"]').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))) expect(h).toBeLessThanOrEqual(16);
    expect((await page.getByTestId('band-legend').boundingBox())!.height).toBeLessThanOrEqual(24);
    // The explanation sits behind the "?".
    const help = page.getByTestId('bands-help-toggle');
    await expect(page.getByTestId('bands-help')).toHaveCount(0);
    await help.click();
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('bands-help')).toContainText(c['bands.note']!);
    await help.click();
    await expect(page.getByTestId('bands-help')).toHaveCount(0);
    const size = await page.locator('.panel-body').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(size.scroll).toBeLessThanOrEqual(size.client);
    expect((await page.locator('.band-strip').first().boundingBox())!.width).toBeGreaterThan(100);
    await axe(page);
    await shot(page, info, `bands-unfolded-${lang}`);
  });
}

/** The date and window these tests share: on the fixtures Europe has five links with other regions, 1534 to 1589, and the window 1510 to 1610 holds them all. */
test.describe('pins, arcs and the region button (#272, PR 3)', () => {
  for (const lang of ['en', 'it'] as const) {
    const c = (lang === 'en' ? en : it) as Record<string, string>;

    test(`up to three best events are pinned on a strip, and a pin opens its event without moving the date (${lang})`, async ({ page }, info) => {
      const errors = pageErrors(page);
      await open(page, hash(lang, 1560, 100));
      await openPanel(page);
      await unfold(page);
      await expect(page.getByTestId('band-row')).toHaveCount(10);
      let total = 0;
      for (const region of REGIONS) {
        const expected = pinsInWindow(LINKS.pins.get(region) ?? [], 1510, 1610);
        total += expected.length;
        const pins = page.locator(`[data-testid="band-row"][data-region="${region}"] [data-testid="band-pin"]`);
        await expect(pins).toHaveCount(expected.length);
        expect(await pins.evaluateAll((els) => els.map((el) => el.getAttribute('data-id')))).toEqual([...expected].sort((a, b) => a.t - b.t).map((p) => p.id));
      }
      expect(total, 'the fixtures pin some event in the window').toBeGreaterThan(0);
      // The strip is measured once the rows are there: every pin lies inside its own strip, and a pin that was not moved sits at its date.
      for (const region of REGIONS) {
        const row = page.locator(`[data-testid="band-row"][data-region="${region}"]`);
        const strip = (await row.locator('.band-strip').boundingBox())!;
        for (const pin of await row.getByTestId('band-pin').all()) {
          const box = (await pin.boundingBox())!;
          expect(box.x, `${region} pin left edge`).toBeGreaterThanOrEqual(strip.x - 0.5);
          expect(box.x + box.width, `${region} pin right edge`).toBeLessThanOrEqual(strip.x + strip.width + 0.5);
          const pinId = await pin.getAttribute('data-id');
          const known = LINKS.pins.get(region)!.find((p) => p.id === pinId)!;
          const at = strip.x + ((known.t - 1510) / 100) * strip.width;
          const ticks = await row.getByTestId('band-pin-tick').count();
          // Within the edge margin and the spreading: the pin is at its date, or a tick marks the date.
          if (Math.abs(box.x + box.width / 2 - at) > 2 && at > strip.x + 12 && at < strip.x + strip.width - 12) expect(ticks, `${region} moved pin has a tick`).toBeGreaterThan(0);
        }
      }
      const first = page.getByTestId('band-pin').first();
      // Named by its date at its own precision, and an estimate says so; drawn hollow when it is one.
      const firstId = await first.getAttribute('data-id');
      const firstPin = [...LINKS.pins.values()].flat().find((p) => p.id === firstId)!;
      await expect(first).toHaveAttribute('data-certain', String(firstPin.certain));
      if (firstPin.certain) await expect(first).toHaveAttribute('aria-label', /, -?\d+( BCE| CE)?$/);
      else await expect(first).toHaveAttribute('aria-label', new RegExp(`\\(${c['bands.estimate.short']!.toLowerCase()}\\)$`));
      await expect(first.locator('.band-pin-mark')).toHaveClass(firstPin.certain ? /^band-pin-mark$/ : /band-pin-estimate/);
      // The legend shows both marks.
      await expect(page.getByTestId('band-legend').locator('.band-pin-mark')).toHaveCount(2);
      const box = await first.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(24);
      expect(box!.height).toBeGreaterThanOrEqual(24);
      const id = await first.getAttribute('data-id');
      await axe(page);
      await shot(page, info, `bands-pins-${lang}`);
      await first.click();
      await expect(page.getByTestId('event-title')).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => page.evaluate(() => decodeURIComponent(window.location.hash)), { timeout: 5_000 }).toContain(`sel=${id}`);
      expect(await page.evaluate(() => window.location.hash)).toContain('t=1560');
      expect(errors).toEqual([]);
    });

    test(`arcs join the rows of linked regions inside the window, with a text list of the pairs (${lang})`, async ({ page }, info) => {
      await open(page, hash(lang, 1560, 100));
      await openPanel(page);
      await unfold(page);
      await expect(page.getByTestId('band-row')).toHaveCount(10);
      const expected = linksInWindow(LINKS.links, 1510, 1610, 1560);
      expect(expected.length, 'the fixtures link regions in this window').toBeGreaterThan(0);
      await expect(page.getByTestId('band-arc')).toHaveCount(expected.length);
      await expect(page.locator('.band-arc-estimate')).toHaveCount(expected.filter((l) => !l.certain).length);
      await expect(page.locator('.band-arc-certain')).toHaveCount(expected.filter((l) => l.certain).length);
      // A dot at each end tells a sighted reader which two rows an arc joins.
      await expect(page.getByTestId('band-arc-dot')).toHaveCount(expected.length * 2);
      // Each arc runs between the vertical centres of the two rows it joins.
      const [arc] = expected;
      const [d, a, b] = await Promise.all([
        page.getByTestId('band-arc').first().getAttribute('d'),
        page.locator(`[data-testid="band-row"]:nth-child(${arc.a + 1})`).boundingBox(),
        page.locator(`[data-testid="band-row"]:nth-child(${arc.b + 1})`).boundingBox(),
      ]);
      const rows = await page.getByTestId('band-rows').boundingBox();
      const [y1, y2] = [a!.y + a!.height / 2 - rows!.y, b!.y + b!.height / 2 - rows!.y];
      expect(Math.abs(Number(d!.match(/^M[-\d.]+ ([-\d.]+)/)![1]) - y1)).toBeLessThan(2);
      // Its x is its date on the strip's scale (the strip's real width, not the one before it was measured).
      const strip = (await page.locator('[data-testid="band-row"] .band-strip').first().boundingBox())!;
      const arcX = Number(d!.match(/^M([-\d.]+) /)![1]);
      expect(Math.abs(arcX - (strip.x - rows!.x + ((arc.t - 1510) / 100) * strip.width))).toBeLessThan(2);
      // No arc end dot sits over the counts: every dot is left of the count column.
      const count = (await page.getByTestId('band-count').first().boundingBox())!;
      for (const dot of await page.getByTestId('band-arc-dot').all()) expect((await dot.boundingBox())!.x + (await dot.boundingBox())!.width).toBeLessThanOrEqual(count.x + 1);
      expect(Math.abs(Number(d!.match(/ ([-\d.]+)$/)![1]) - y2)).toBeLessThan(2);
      // The pairs, as text.
      const text = await page.getByTestId('band-links').textContent();
      for (const { a: ia, b: ib } of expected) {
        expect(text).toContain(c[REGION_KEYS[REGIONS[ia] as keyof typeof REGION_KEYS]]!);
        expect(text).toContain(c[REGION_KEYS[REGIONS[ib] as keyof typeof REGION_KEYS]]!);
      }
      await shot(page, info, `bands-arcs-${lang}`);
      // Outside the window there are none.
      await page.evaluate(() => { window.location.hash = '#lang=en&t=1000&s=100&c=10,48&z=2'; });
      await expect(page.getByTestId('band-arc')).toHaveCount(0);
      await expect(page.getByTestId('band-links')).toHaveCount(0);
    });

    test(`"verified only" hides the pins of unreviewed events and the dashed arcs (${lang})`, async ({ page }) => {
      await open(page, `${hash(lang, 1560, 100)}&l=verified`);
      await openPanel(page);
      await unfold(page);
      await expect(page.getByTestId('band-row')).toHaveCount(10);
      const pins = REGIONS.flatMap((r) => pinsInWindow(verifiedPins(LINKS.pins.get(r) ?? []), 1510, 1610));
      await expect(page.getByTestId('band-pin')).toHaveCount(pins.length);
      const arcs = linksInWindow(verifiedLinks(LINKS.links), 1510, 1610, 1560);
      await expect(page.getByTestId('band-arc')).toHaveCount(arcs.length);
      await expect(page.locator('.band-arc-estimate')).toHaveCount(0);
    });

    test(`a failed pins-and-links load is offered again, and the strips stay (${lang})`, async ({ page }) => {
      let calls = 0;
      await page.route('**/data/events/region-links.json', (route) => (++calls === 1 ? route.fulfill({ status: 500, body: 'test failure' }) : route.continue()));
      await open(page, hash(lang, 1560, 100));
      await openPanel(page);
      await unfold(page);
      await expect(page.getByTestId('band-row')).toHaveCount(10);
      const retry = page.getByTestId('band-retry');
      await expect(retry).toBeVisible();
      await expect(page.getByTestId('band-pin')).toHaveCount(0);
      await retry.getByRole('button').click();
      await expect(retry).toHaveCount(0);
      await expect(page.getByTestId('band-pin').first()).toBeVisible();
      expect(calls).toBe(2);
    });

    test(`pressing a region's name takes the map there, keeps the date, and "Here" follows (${lang})`, async ({ page }) => {
      await open(page, hash(lang, 1560, 100));
      await openPanel(page);
      await unfold(page);
      await expect(page.getByTestId('band-row')).toHaveCount(10);
      const oceania = page.locator('[data-testid="band-row"][data-region="oceania"] [data-testid="band-goto"]');
      const goto = c['bands.goto']!.replace('{region}', c['region.oceania']!);
      // Wide: the name is the label. Phone: the short name shows and the hidden text names the action.
      if ((await oceania.getAttribute('aria-label')) === null) await expect(oceania).toContainText(goto);
      else await expect(oceania).toHaveAttribute('aria-label', goto);
      await oceania.click();
      await expect(page.getByTestId('panel-area')).toHaveText(c['region.oceania']!, { timeout: 30_000 });
      await expect(page.locator('[data-testid="band-row"].band-row-here')).toHaveAttribute('data-region', 'oceania');
      const camera = () => page.evaluate(() => {
        const m = /[#&]c=(-?[\d.]+),(-?[\d.]+)/.exec(window.location.hash);
        const z = /[#&]z=([\d.]+)/.exec(window.location.hash);
        return { lon: Number(m?.[1]), lat: Number(m?.[2]), z: Number(z?.[1]) };
      });
      await expect.poll(async () => Math.round((await camera()).lon), { timeout: 10_000 }).toBeGreaterThan(120);
      const after = await camera();
      expect(after.lat).toBeLessThan(0);
      expect(after.z).toBeLessThanOrEqual(2.4);
      expect(await page.evaluate(() => window.location.hash)).toContain('t=1560');
    });
  }
});
