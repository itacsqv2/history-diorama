import AxeBuilder from '@axe-core/playwright';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { openPanel } from './lists-helpers';
import { jump, mapIdle, pageErrors, shot } from './map-helpers';

/**
 * Issue #280, PR 2: the "How people dressed" section on the fixture build, on desktop and mobile. The fixture build has
 * no clothing shard (the data comes from the pipeline run, outside the build), so a route serves the small shard of
 * `app/e2e/fixtures/dress/` for Europe 1500 to 1800 and answers 404 for every other cell, as the data host does for a cell
 * with fewer than 3 objects. It proves the lazy load, the grid, the badges, the lightbox with Escape and focus return,
 * both languages and axe. Screenshots go to test-results/shots/.
 */

type Lang = 'en' | 'it';
const catalogues: Record<Lang, Record<string, string>> = { en, it };
const ROOT = fileURLToPath(new URL('./fixtures/dress/', import.meta.url));
const EUROPE_1700 = (lang: Lang) => `/#lang=${lang}&p=flat&t=1700&s=200&c=10,50&z=4`;

test.beforeEach(({ page: _page }, info) => {
  test.skip(info.project.name === 'desktop-gpu', 'the section is proven on desktop and mobile; desktop-gpu runs the budgets');
});

/** Serves the fixture shard and its images; any other path is a 404. Returns the paths asked for, in order. */
async function serveDress(page: Page, broken: string[] = []): Promise<string[]> {
  const asked: string[] = [];
  await page.route('**/data/dress/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/data/dress/', '');
    asked.push(path);
    // East Asia 1500-1800 is the Europe shard under another name, with its own title, so a change of cell is visible.
    if (path === 'east-asia-1500-1800.json') {
      const doc = JSON.parse(readFileSync(join(ROOT, 'europe-1500-1800.json'), 'utf8')) as { region: string; items: { title: string }[] };
      doc.region = 'east-asia';
      doc.items = doc.items.map((i) => ({ ...i, title: `${i.title} (east)` }));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(doc) });
    }
    const file = join(ROOT, path);
    if (path.includes('..') || broken.includes(path) || !existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ status: 200, path: file });
  });
  return asked;
}

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
async function axeSection(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .include('[data-testid="dress"]')
    .withTags(AXE_TAGS)
    .options({ rules: { 'target-size': { enabled: true } } })
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
}

for (const lang of ['en', 'it'] as const) {
  test(`the section loads lazily, shows the grid and badges, and the lightbox opens and closes (${lang})`, async ({ page }, info) => {
    const c = catalogues[lang];
    const errors = pageErrors(page);
    const asked = await serveDress(page);
    await page.goto(EUROPE_1700(lang));
    await mapIdle(page);
    // Nothing is fetched while the panel is closed, whatever the map shows.
    await page.waitForTimeout(500);
    expect(asked).toEqual([]);
    await openPanel(page);
    const section = page.getByTestId('dress');
    await expect(section).toBeVisible({ timeout: 30_000 });
    // One shard, for the cell of the view, and no other.
    expect(asked.filter((p) => p.endsWith('.json'))).toEqual(['europe-1500-1800.json']);
    await expect(page.getByTestId('panel-dress')).toHaveText(c['dress.heading']);
    await expect(page.getByTestId('dress-area')).toHaveText(`${c['region.europe']}, ${c['dress.era.1500-1800']}`);
    const tiles = page.getByTestId('dress-item');
    await expect(tiles).toHaveCount(4);
    // Each thumbnail has its size and loads lazily; the 960 px files are not asked for yet.
    for (const img of await section.locator('.dress-tile img').all()) {
      await expect(img).toHaveAttribute('loading', 'lazy');
      await expect(img).toHaveAttribute('width', /^\d+$/);
      await expect(img).toHaveAttribute('height', /^\d+$/);
    }
    expect(asked.some((p) => p.endsWith('-960.webp'))).toBe(false);
    // Each item has its badge with a word.
    const badges = await page.getByTestId('dress-grid').getByTestId('dress-badge').allTextContents();
    expect(badges.sort()).toEqual([c['dress.badge.artefact'], c['dress.badge.artefact'], c['dress.badge.depiction'], c['dress.badge.depiction']].sort());
    await expect(page.getByTestId('dress-count')).toContainText('4');
    await section.scrollIntoViewIfNeeded();
    await shot(page, info, `dress-section-${lang}`);
    await axeSection(page);

    // The lightbox: the 960 px picture, every fact, the licence and the museum link.
    const first = page.getByTestId('dress-open').first();
    await first.click();
    const box = page.getByTestId('dress-lightbox');
    await expect(box).toBeVisible();
    await expect.poll(() => asked.filter((p) => p.endsWith('-960.webp'))).toEqual(['img/cleveland-2001-960.webp']);
    await expect(page.getByTestId('dress-image')).toHaveAttribute('src', '/data/dress/img/cleveland-2001-960.webp');
    await expect(page.getByTestId('dress-lightbox-title')).toHaveText('Test doublet (fixture)');
    await expect(page.getByTestId('dress-fact-date')).toContainText('ca. 1600');
    await expect(page.getByTestId('dress-fact-maker')).toContainText('Fixture Workshop');
    await expect(page.getByTestId('dress-fact-museum')).toContainText('The Cleveland Museum of Art');
    const licence = page.getByTestId('dress-fact-licence').getByRole('link');
    await expect(licence).toHaveText('CC0 1.0');
    await expect(licence).toHaveAttribute('href', 'https://creativecommons.org/publicdomain/zero/1.0/');
    const museum = box.getByRole('link', { name: c['dress.museumPage'] });
    await expect(museum).toHaveAttribute('href', 'https://clevelandart.org/art/1900.2001');
    await expect(museum).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(box.getByTestId('dress-badge')).toHaveText(c['dress.badge.artefact']);
    await shot(page, info, `dress-lightbox-${lang}`);
    await axeSection(page);

    // Next picture: a depiction, with no maker row; then Escape closes and focus returns to the tile of the picture shown.
    await page.getByTestId('dress-next').click();
    await page.getByTestId('dress-next').click();
    await expect(page.getByTestId('dress-lightbox-title')).toHaveText('Portrait of a woman in a ruff (fixture)');
    await expect(box.getByTestId('dress-badge')).toHaveText(c['dress.badge.depiction']);
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('dress-counter')).toContainText('2');
    await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    // Focus goes to the tile of the picture the dialog showed last (the second, after the arrow keys), not the one that opened it.
    await expect(page.getByTestId('dress-open').nth(1)).toBeFocused();
    // Escape closed the dialog only: the panel stays open.
    await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'true');
    // The close button does the same for a different tile.
    const third = page.getByTestId('dress-open').nth(2);
    await third.click();
    await page.getByTestId('dress-close').click();
    await expect(box).toHaveCount(0);
    await expect(third).toBeFocused();
    expect(errors).toEqual([]);
  });
}

test('a cell with no shard shows nothing: another era, another region, and before 3400 BCE', async ({ page }) => {
  const asked = await serveDress(page);
  // Europe, but 1900: the era 1800-on has no file here.
  await page.goto('/#lang=en&p=flat&t=1900&s=200&c=10,50&z=4');
  await mapIdle(page);
  await openPanel(page);
  await expect.poll(() => asked.filter((p) => p.endsWith('.json'))).toEqual(['europe-1800-on.json']);
  await expect(page.getByTestId('dress')).toHaveCount(0);
  // Oceania in 1700: no file either.
  await page.goto('/#lang=en&p=flat&t=1700&s=200&c=150,-25&z=4');
  await mapIdle(page);
  await openPanel(page);
  await expect.poll(() => asked.filter((p) => p.endsWith('oceania-1500-1800.json'))).toHaveLength(1);
  await expect(page.getByTestId('dress')).toHaveCount(0);
  // Deep time: no region is named and nothing is asked.
  const before = asked.length;
  await page.goto('/#lang=en&p=flat&t=-100000000&s=1000000');
  await mapIdle(page);
  await openPanel(page);
  await expect(page.getByTestId('deep-panel')).toBeVisible();
  expect(asked.length).toBe(before);
  await expect(page.getByTestId('dress')).toHaveCount(0);
});

test('a picture that does not load says so, and a failed thumbnail leaves no empty box', async ({ page }) => {
  await serveDress(page, ['img/met-1001-960.webp', 'img/met-1002-240.webp']);
  await page.goto(EUROPE_1700('en'));
  await mapIdle(page);
  await openPanel(page);
  await expect(page.getByTestId('dress')).toBeVisible({ timeout: 30_000 });
  // The thumbnail of met:1002 is gone, three tiles are left (the section stays for the rest).
  await expect(page.getByTestId('dress-item')).toHaveCount(3);
  await page.getByTestId('dress-item').filter({ has: page.locator('[alt^="Portrait of a woman"]') }).getByTestId('dress-open').click();
  await expect(page.getByTestId('dress-image-failed')).toHaveText(en['dress.imageFailed']);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dress-lightbox')).toHaveCount(0);
});

test('panning to another region with the panel open changes the area text and the shard', async ({ page }) => {
  const asked = await serveDress(page);
  await page.goto(EUROPE_1700('en'));
  await mapIdle(page);
  await openPanel(page);
  await expect(page.getByTestId('dress-area')).toHaveText(`${en['region.europe']}, ${en['dress.era.1500-1800']}`, { timeout: 30_000 });
  await jump(page, [120, 35], 4);
  await expect(page.getByTestId('dress-area')).toHaveText(`${en['region.east-asia']}, ${en['dress.era.1500-1800']}`);
  await expect(page.getByTestId('dress-title').first()).toContainText('(east)');
  expect(asked.filter((p) => p.endsWith('.json'))).toEqual(['europe-1500-1800.json', 'east-asia-1500-1800.json']);
});

test('with the Events layer off the region still follows the map', async ({ page }) => {
  const asked = await serveDress(page);
  await page.goto(EUROPE_1700('en'));
  await mapIdle(page);
  await openPanel(page);
  await expect(page.getByTestId('dress')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('layers-open').click();
  await page.getByTestId('layer-events').click();
  await expect(page.getByTestId('layer-events')).not.toBeChecked();
  await page.keyboard.press('Escape');
  await jump(page, [120, 35], 4);
  await expect(page.getByTestId('dress-area')).toHaveText(`${en['region.east-asia']}, ${en['dress.era.1500-1800']}`);
  expect(asked.filter((p) => p.endsWith('.json'))).toContain('east-asia-1500-1800.json');
});
