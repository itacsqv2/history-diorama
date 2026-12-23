import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { hashKey } from './lists-helpers';
import { mapIdle } from './map-helpers';

/**
 * The guided journey's card and its entry point (#271, part 3), on the fixture path `fixture-voyage`: 4 steps; step 2 is
 * Santo Domingo, 1496, which cites the Crown of Castile (`wd:Q217196`). The controller itself is proven in `guided-journey.spec.ts`.
 */
const ID = 'fixture-voyage';
const CASTILE = 'wd:Q217196';

/** `DIORAMA_SHOTS_DIR` names a folder outside `test-results`, which every Playwright run wipes. */
async function save(page: Page, project: string, name: string): Promise<void> {
  const dir = process.env.DIORAMA_SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}-${project}.png`) });
}

/** The way to the list: its own top bar button on a desktop, an item in the layers menu on a phone (one row at 390 px). */
const phone = (info: TestInfo) => info.project.name === 'mobile';
async function openList(page: Page, info: TestInfo): Promise<void> {
  if (phone(info)) {
    await page.getByTestId('layers-open').click();
    await page.getByTestId('journeys-layers-open').click();
  } else {
    await page.getByTestId('journeys-open').click();
  }
}

const open = async (page: Page, hash: string) => {
  await page.goto(`/#${hash}`);
  await expect(page.getByTestId('journey')).toBeVisible();
  await mapIdle(page);
};

/** The paint of the first polity border layer on the map, as text. */
const lineColour = (page: Page) =>
  page.evaluate(() => {
    const map = window.__map as unknown as { getStyle(): { layers: { id: string; paint?: Record<string, unknown> }[] } };
    const layer = map.getStyle().layers.find((l) => l.id.startsWith('polity-line@') && l.paint?.['line-opacity'] === 1) ?? map.getStyle().layers.find((l) => l.id.startsWith('polity-line@'));
    return JSON.stringify(layer?.paint?.['line-color'] ?? null);
  });

test('the dots name every step, mark the current one, and go to the step they name', async ({ page }) => {
  await open(page, `j=${ID}.2&lang=en`);
  const dots = page.getByRole('list', { name: 'Steps' }).getByRole('button');
  await expect(dots).toHaveCount(4);
  await expect(page.getByTestId('journey-dot-2')).toHaveAttribute('aria-current', 'step');
  await expect(page.getByTestId('journey-dot-3')).not.toHaveAttribute('aria-current', 'step');
  await expect(page.getByTestId('journey-dot-3')).toHaveAccessibleName('Step 3 of 4');
  await page.getByTestId('journey-dot-3').click();
  await expect(page.getByTestId('journey-step')).toHaveText('Step 3 of 4');
  await expect.poll(() => hashKey(page, 'j')).toBe(`${ID}.3`);
  await expect(page.getByTestId('journey-dot-3')).toHaveAttribute('aria-current', 'step');
});

test('the badges say how sure each part is, in words and in a mark', async ({ page }, info) => {
  await open(page, `j=${ID}.2&lang=en`);
  // Details are open on a desktop and folded on a phone.
  if (info.project.name === 'mobile') await page.getByTestId('journey-details').click();
  const badges = page.getByTestId('journey-badges');
  await expect(badges.locator('[data-group="date"]')).toHaveText(/^Date:\s*year only$/);
  await expect(badges.locator('[data-group="record"]')).toHaveText(/^Record:\s*unreviewed$/);
  await expect(badges.locator('[data-group="borders"]')).toHaveText(/^Borders:\s*reconstruction$/);
  // Each badge has a mark, hidden from a screen reader: the words carry the meaning.
  await expect(badges.locator('.cert-mark')).toHaveCount(3);
  await expect(badges.locator('.cert-mark').first()).toHaveAttribute('aria-hidden', 'true');
});

test('Italian: the badges, the dots and the details button are in Italian', async ({ page }, info) => {
  await open(page, `j=${ID}.2&lang=it`);
  if (info.project.name === 'mobile') await page.getByTestId('journey-details').click();
  await expect(page.getByTestId('journey-badges').locator('[data-group="date"]')).toHaveText(/^Data:\s*solo l'anno$/);
  await expect(page.getByTestId('journey-badges').locator('[data-group="record"]')).toHaveText(/^Scheda:\s*non verificata$/);
  await expect(page.getByTestId('journey-badges').locator('[data-group="borders"]')).toHaveText(/^Confini:\s*ricostruzione$/);
  await expect(page.getByTestId('journey-dot-3')).toHaveAccessibleName('Passo 3 di 4');
  await expect(page.getByTestId('journey-details')).toHaveText('Nascondi i dettagli');
});

test('the polities a step cites are outlined on the map, and the outline follows the step', async ({ page }) => {
  await open(page, `j=${ID}.2&lang=en`);
  await expect.poll(() => lineColour(page)).toContain(CASTILE);
  // Step 1 cites no polity: the style's own outline comes back.
  await page.getByTestId('journey-dot-1').click();
  await expect.poll(() => lineColour(page)).not.toContain(CASTILE);
  await page.getByTestId('journey-dot-2').click();
  await expect.poll(() => lineColour(page)).toContain(CASTILE);
  await page.getByTestId('journey-leave').click();
  await expect.poll(() => lineColour(page)).not.toContain(CASTILE);
});

test('the journeys menu lists the paths, opens one at its first step, and closes', async ({ page }, info) => {
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await expect(page.getByTestId(phone(info) ? 'layers-menu' : 'journeys-menu')).toBeHidden();
  await openList(page, info);
  const row = page.getByTestId(`journey-open-${ID}`);
  await expect(row).toBeVisible();
  await expect(row).toContainText('A fixture journey (test data)');
  await expect(row).toContainText('4 steps, 1473 to 1515');
  await row.click();
  await expect(page.getByTestId('journey')).toBeVisible();
  await expect(page.getByTestId('journey-step')).toHaveText('Step 1 of 4');
  await expect.poll(() => hashKey(page, 'j')).toBe(`${ID}.1`);
  await expect(page.getByTestId(phone(info) ? 'layers-menu' : 'journeys-menu')).toBeHidden();
});

test('Italian: the menu names, the title and the count are in Italian', async ({ page }, info) => {
  await page.goto('/#t=1500&lang=it');
  await mapIdle(page);
  await openList(page, info);
  const row = page.getByTestId(`journey-open-${ID}`);
  await expect(row).toContainText('Un percorso di prova (dati di test)');
  await expect(row).toContainText('4 passi, da 1473 a 1515');
});

test('the cited outline and the borders badge go while the reader is off the step, and come back with Back to step', async ({ page }, info) => {
  await open(page, `t=1500&s=20&j=${ID}.2&lang=en`);
  await expect(page.getByTestId('journey-return')).toBeVisible();
  await expect.poll(() => lineColour(page)).not.toContain(CASTILE);
  if (phone(info)) await page.getByTestId('journey-details').click();
  await expect(page.getByTestId('journey-badges').locator('[data-group="borders"]')).toHaveCount(0);
  await page.getByTestId('journey-return').click();
  await expect.poll(() => lineColour(page)).toContain(CASTILE);
  await expect(page.getByTestId('journey-badges').locator('[data-group="borders"]')).toHaveCount(1);
});

test('after a pick from the menu, Leave gives focus back to the button that opened it', async ({ page }, info) => {
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await openList(page, info);
  await page.getByTestId(`journey-open-${ID}`).click();
  await expect(page.getByTestId('journey')).toBeVisible();
  await page.getByTestId('journey-leave').click();
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await expect(page.getByTestId(phone(info) ? 'layers-open' : 'journeys-open')).toBeFocused();
});

test('a list chunk that fails to load shows a notice, and Retry loads it', async ({ page }, info) => {
  await page.route('**/assets/JourneyList-*.js', (route) => route.abort());
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await openList(page, info);
  await expect(page.getByTestId('journeys-chunk-notice')).toBeVisible();
  // The rest of the app still works.
  await expect(page.getByTestId('credits-open')).toBeVisible();
  // Escape closes the menu while the chunk has failed (a desktop disclosure; the layers menu has its own Escape).
  if (!phone(info)) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('journeys-menu')).toBeHidden();
    await page.getByTestId('journeys-open').click();
  }
  await page.unroute('**/assets/JourneyList-*.js');
  await page.getByTestId('journeys-chunk-notice').getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByTestId(`journey-open-${ID}`)).toBeVisible();
});

test('the menu: Escape closes it and returns focus; a failed list shows a notice and Retry reads it again', async ({ page }, info) => {
  let reads = 0;
  await page.route('**/data/journeys/index.json', (route) => {
    reads += 1;
    return reads === 1 ? route.fulfill({ status: 500, body: 'boom' }) : route.fallback();
  });
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await openList(page, info);
  await expect(page.getByTestId('journeys-notice')).toBeVisible();
  await page.getByTestId('journeys-notice').getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByTestId(`journey-open-${ID}`)).toBeVisible();
  await page.getByTestId(`journey-open-${ID}`).focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(phone(info) ? 'layers-menu' : 'journeys-menu')).toBeHidden();
  await expect(page.getByTestId(phone(info) ? 'layers-open' : 'journeys-open')).toBeFocused();
  expect(reads).toBe(2);
});

test('the card is compact on a phone and leaves the map in view between it and the sheet', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'the phone layout');
  await open(page, `j=${ID}.2&lang=en`);
  await expect(page.getByTestId('journey')).toHaveAttribute('data-details', 'false');
  await expect(page.getByTestId('journey-badges')).toBeHidden();
  // On a phone the sheet stays at its peek during a journey: the event is in it, and shut.
  await expect(page.getByTestId('event')).toBeAttached();
  const card = (await page.getByTestId('journey').boundingBox())!;
  const sheet = (await page.getByTestId('panel').boundingBox())!;
  const view = page.viewportSize()!;
  // The card takes less than a quarter of the screen, and at least 70 px of map show between it and the sheet.
  expect(card.height).toBeLessThan(view.height / 4);
  expect(sheet.y - (card.y + card.height)).toBeGreaterThanOrEqual(70);
  // The details open on request and close again.
  await page.getByTestId('journey-details').click();
  await expect(page.getByTestId('journey-badges')).toBeVisible();
  await page.getByTestId('journey-details').click();
  await expect(page.getByTestId('journey-badges')).toBeHidden();
});

test('at 390 x 844 the top bar is one row, and the journeys entry is in the layers menu', async ({ page }, info) => {
  test.skip(!phone(info), 'the phone layout');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  const bar = (await page.locator('header.topbar').boundingBox())!;
  // One row: 44 px controls, 8 px from the top, no wrap. Two rows were 100 px.
  expect(bar.height).toBeLessThanOrEqual(46);
  // The first-visit guide hint hangs under the bar, out of its row.
  const tops = await page.locator('header.topbar > :not(.guide-hint)').locator('button:visible').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
  await expect(page.getByTestId('journeys-open')).toBeHidden();
  await page.getByTestId('layers-open').click();
  await page.getByTestId('journeys-layers-open').click();
  await expect(page.getByTestId(`journey-open-${ID}`)).toBeVisible();
});

test('on a phone the sheet stays at its peek and the step place is in the clear part of the map', async ({ page }, info) => {
  test.skip(!phone(info), 'the phone layout');
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, `j=${ID}.2&lang=en`);
  // On a phone the sheet stays at its peek during a journey: the event is in it, and shut.
  await expect(page.getByTestId('event')).toBeAttached();
  await expect(page.getByTestId('panel-toggle')).toHaveAttribute('aria-expanded', 'false');
  // The camera settles, then the marker of Santo Domingo (the step's centre) sits between the card and the sheet.
  await expect
    .poll(async () => {
      const at = await page.evaluate(() => {
        const map = window.__map as unknown as { project(p: [number, number]): { x: number; y: number } };
        const p = map.project([-69.94, 18.46]);
        const area = document.querySelector('[data-testid="map-area"]')!.getBoundingClientRect();
        return { x: p.x, y: p.y + area.top };
      });
      const card = (await page.getByTestId('journey').boundingBox())!;
      const sheet = (await page.getByTestId('panel').boundingBox())!;
      return at.y > card.y + card.height + 8 && at.y < sheet.y - 8 && at.x > 8 && at.x < 382;
    })
    .toBe(true);
  // The camera is padded for the card and the sheet peek, and not at all once the journey is left.
  const padding = () => page.evaluate(() => (window.__map as unknown as { getPadding(): { top: number; bottom: number; left: number; right: number } }).getPadding());
  expect((await padding()).top).toBeGreaterThan(40);
  expect((await padding()).bottom).toBeGreaterThan(20);
  await page.getByTestId('journey-leave').click();
  await expect(page.getByTestId('journey')).toHaveCount(0);
  await expect.poll(padding).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
});

test('the card and the open menu pass axe', async ({ page }, info) => {
  await open(page, `j=${ID}.2&lang=en`);
  if (info.project.name === 'mobile') await page.getByTestId('journey-details').click();
  await openList(page, info);
  await expect(page.getByTestId(`journey-open-${ID}`)).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="journey"]').include(phone(info) ? '[data-testid="layers-menu"]' : '[data-testid="journeys-menu"]').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
});

for (const lang of ['en', 'it'] as const) {
  test(`screenshots: the card with an event open, and the menu (${lang})`, async ({ page }, info) => {
    await open(page, `j=${ID}.2&lang=${lang}`);
    // On a phone the sheet stays at its peek during a journey: the event is in it, and shut.
  await expect(page.getByTestId('event')).toBeAttached();
    await save(page, info.project.name, `journey-card-${lang}`);
    if (info.project.name === 'mobile') {
      await page.getByTestId('journey-details').click();
      await save(page, info.project.name, `journey-card-details-${lang}`);
    }
    await openList(page, info);
    await expect(page.getByTestId(`journey-open-${ID}`)).toBeVisible();
    await save(page, info.project.name, `journey-menu-${lang}`);
  });
}
