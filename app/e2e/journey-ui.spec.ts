import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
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
  await expect(badges.locator('[data-group="date"]')).toHaveText(/Date:\s*estimate/);
  await expect(badges.locator('[data-group="record"]')).toHaveText(/Record:\s*Unreviewed/);
  await expect(badges.locator('[data-group="borders"]')).toHaveText(/Borders:\s*Reconstruction/);
  // Each badge has a mark, hidden from a screen reader: the words carry the meaning.
  await expect(badges.locator('.cert-mark')).toHaveCount(3);
  await expect(badges.locator('.cert-mark').first()).toHaveAttribute('aria-hidden', 'true');
});

test('Italian: the badges, the dots and the details button are in Italian', async ({ page }, info) => {
  await open(page, `j=${ID}.2&lang=it`);
  if (info.project.name === 'mobile') await page.getByTestId('journey-details').click();
  await expect(page.getByTestId('journey-badges').locator('[data-group="date"]')).toHaveText(/Data:\s*stima/);
  await expect(page.getByTestId('journey-badges').locator('[data-group="record"]')).toHaveText(/Scheda:\s*Non verificato/);
  await expect(page.getByTestId('journey-badges').locator('[data-group="borders"]')).toHaveText(/Confini:\s*Ricostruzione/);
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

test('the journeys menu lists the paths, opens one at its first step, and closes', async ({ page }) => {
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await expect(page.getByTestId('journeys-menu')).toBeHidden();
  await page.getByTestId('journeys-open').click();
  const row = page.getByTestId(`journey-open-${ID}`);
  await expect(row).toBeVisible();
  await expect(row).toContainText('A fixture journey (test data)');
  await expect(row).toContainText('4 steps, 1473 to 1515');
  await row.click();
  await expect(page.getByTestId('journey')).toBeVisible();
  await expect(page.getByTestId('journey-step')).toHaveText('Step 1 of 4');
  await expect.poll(() => hashKey(page, 'j')).toBe(`${ID}.1`);
  await expect(page.getByTestId('journeys-menu')).toBeHidden();
});

test('Italian: the menu names, the title and the count are in Italian', async ({ page }) => {
  await page.goto('/#t=1500&lang=it');
  await mapIdle(page);
  await page.getByTestId('journeys-open').click();
  const row = page.getByTestId(`journey-open-${ID}`);
  await expect(row).toContainText('Un percorso di prova (dati di test)');
  await expect(row).toContainText('4 passi, da 1473 a 1515');
});

test('the menu: Escape closes it and returns focus; a failed list shows a notice and Retry reads it again', async ({ page }) => {
  let reads = 0;
  await page.route('**/data/journeys/index.json', (route) => {
    reads += 1;
    return reads === 1 ? route.fulfill({ status: 500, body: 'boom' }) : route.fallback();
  });
  await page.goto('/#t=1500&lang=en');
  await mapIdle(page);
  await page.getByTestId('journeys-open').click();
  await expect(page.getByTestId('journeys-notice')).toBeVisible();
  await page.getByTestId('journeys-notice').getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByTestId(`journey-open-${ID}`)).toBeVisible();
  await page.getByTestId(`journey-open-${ID}`).focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('journeys-menu')).toBeHidden();
  await expect(page.getByTestId('journeys-open')).toBeFocused();
  expect(reads).toBe(2);
});

test('the card is compact on a phone and leaves the map in view between it and the sheet', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'the phone layout');
  await open(page, `j=${ID}.2&lang=en`);
  await expect(page.getByTestId('journey')).toHaveAttribute('data-details', 'false');
  await expect(page.getByTestId('journey-badges')).toBeHidden();
  await expect(page.getByTestId('event')).toBeVisible();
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

test('the card and the open menu pass axe', async ({ page }, info) => {
  await open(page, `j=${ID}.2&lang=en`);
  if (info.project.name === 'mobile') await page.getByTestId('journey-details').click();
  await page.getByTestId('journeys-open').click();
  await expect(page.getByTestId(`journey-open-${ID}`)).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).include('[data-testid="journey"]').include('[data-testid="journeys-menu"]').analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
});

for (const lang of ['en', 'it'] as const) {
  test(`screenshots: the card with an event open, and the menu (${lang})`, async ({ page }, info) => {
    await open(page, `j=${ID}.2&lang=${lang}`);
    await expect(page.getByTestId('event')).toBeVisible();
    await save(page, info.project.name, `journey-card-${lang}`);
    if (info.project.name === 'mobile') {
      await page.getByTestId('journey-details').click();
      await save(page, info.project.name, `journey-card-details-${lang}`);
    }
    await page.getByTestId('journeys-open').click();
    await expect(page.getByTestId(`journey-open-${ID}`)).toBeVisible();
    await save(page, info.project.name, `journey-menu-${lang}`);
  });
}
