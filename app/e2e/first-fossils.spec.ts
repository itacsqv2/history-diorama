import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { openPanel } from './lists-helpers';
import { mapIdle, pageErrors } from './map-helpers';

/**
 * Issue #247, part a, PR 2: the first known fossils of the stage under the date (in the paleogeography card) and the
 * mass extinction ticks under the geologic bar. On the fixture build `life/first-appearances.json` holds the whole real
 * list of phyla and classes: the Fortunian (538.8 to 529 Ma) has 30 groups, the Maastrichtian ends with the
 * Cretaceous-Paleogene extinction at 66 Ma. The file is requested once, and only when deep time shows.
 */

const LIFE = '/data/life/first-appearances.json';
const at = (ma: number) => 2000 - ma * 1e6;
// 20 Myr wide: one stage at a time, no extinction tick besides the one at an edge.
const stageView = (ma: number, lang: 'en' | 'it') => `t=${at(ma)}&s=20000000&c=-100,35&z=3&lang=${lang}`;
// 600 Myr wide, centred on 300 Ma: the Phanerozoic, every extinction event inside.
const wideView = (lang: 'en' | 'it', ma = 300) => `t=${at(ma)}&s=600000000&c=-100,35&z=3&lang=${lang}`;

function requestsTo(page: Page, part: string): string[] {
  const urls: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes(part)) urls.push(r.url());
  });
  return urls;
}

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

async function axe(page: Page, include: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include(include).options({ rules: { 'target-size': { enabled: true } } }).analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
  expect(serious).toEqual([]);
}

const SHOTS = process.env.SHOTS_DIR ?? 'test-results/shots';
function shot(page: Page, info: TestInfo, name: string) {
  return page.screenshot({ path: `${SHOTS}/first-fossils-${name}-${info.project.name}.png` });
}
const phone = (page: Page): boolean => (page.viewportSize()?.width ?? 0) <= 760;

/** The deep-time panel, open: the side panel on a desktop, the sheet on a phone. */
async function openDeepPanel(page: Page): Promise<void> {
  await openPanel(page);
  await expect(page.getByTestId('deep-panel')).toBeVisible();
}

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  const c = cat as Record<string, string>;

  test(`the panel lists the groups whose first known fossil falls in the stage: five rows, the caveat, a button for all (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, stageView(535, lang));
    await openDeepPanel(page);
    const block = page.getByTestId('life-block');
    await expect(block).toBeVisible();
    await expect(page.getByTestId('life-heading')).toContainText(c['panel.life.heading']!.split('{')[0]!.trim());
    await expect(page.getByTestId('life-heading').locator('[lang="en"]')).toHaveText('Fortunian');
    // The exact words and one space between each: the stage name in its own span must not add a second one.
    const heading = lang === 'en' ? 'First known fossils in the Fortunian 538.8 Ma \u2013 529 Ma' : 'Primi fossili noti nel Fortunian 538,8 Ma \u2013 529 Ma';
    expect(await page.getByTestId('life-heading').evaluate((el) => el.textContent)).toBe(heading);
    await expect(page.getByTestId('life-count')).toHaveText('30');
    await expect(block).toContainText(lang === 'en' ? 'groups of living things' : 'gruppi di esseri viventi');
    const rows = page.getByTestId('life-row');
    await expect(rows).toHaveCount(5);
    await expect(rows.first().locator('[lang="la"]')).toHaveText('Chaetognatha');
    await expect(page.getByTestId('life-rule')).toHaveText(c['panel.life.rule']!);
    const toggle = page.getByTestId('life-toggle');
    await expect(toggle).toHaveText(c['panel.life.all']!.replace('{n}', '30'));
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await shot(page, info, `${lang}-535ma-panel`);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle).toHaveText(c['panel.life.hide']!);
    await expect(rows).toHaveCount(30);
    await axe(page, '[data-testid="deep-panel"]');
    await shot(page, info, `${lang}-535ma-panel-all`);
    await toggle.click();
    await expect(rows).toHaveCount(5);
    expect(errors).toEqual([]);
  });

  test(`the map card keeps no first-fossil text, and on a phone stays short enough to leave the map visible (${lang})`, async ({ page }, info) => {
    await open(page, stageView(535, lang));
    const note = page.getByTestId('paleo-note');
    await expect(note).toBeVisible();
    await openDeepPanel(page);
    await expect(page.getByTestId('life-block')).toBeVisible();
    expect(await note.innerText()).not.toContain(c['panel.life.heading']!.split('{')[0]!.trim());
    if (phone(page)) {
      // The card is collapsed to its first line: the map stays the larger part of the screen.
      const h = (await note.boundingBox())!.height;
      expect(h).toBeLessThan((page.viewportSize()!.height) * 0.3);
    }
    await shot(page, info, `${lang}-535ma-card`);
  });

  test(`the end-Cretaceous edge: the panel names the extinction with its date and a link in the app's style, the timeline ticks all 13 events (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, `t=${at(69)}&s=800000000&c=-100,35&z=3&lang=${lang}`);
    await openDeepPanel(page);
    const ends = page.getByTestId('life-ends');
    await expect(ends).toBeVisible();
    await expect(ends).toContainText('66 Ma');
    const link = ends.getByRole('link');
    await expect(link).toHaveAttribute('href', /^https:\/\//);
    await expect(link).toHaveAttribute('target', '_blank');
    // The app's link style (ink, accent underline), not the browser's default blue.
    expect(await link.evaluate((el) => getComputedStyle(el).color)).not.toBe('rgb(0, 0, 238)');
    // 800 Myr around 69 Ma holds all 13 events: each is a tick, or part of a count tick where two are too close.
    const ticks = page.getByTestId('life-tick');
    await expect(page.getByTestId('timeline-life')).toBeVisible();
    const counts = await ticks.evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-count'))));
    expect(counts.reduce((a, b) => a + b, 0)).toBe(13);
    for (const tick of await ticks.all()) {
      const box = (await tick.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(24);
      expect(box.height).toBeGreaterThanOrEqual(24);
    }
    // On a desktop the end-Cretaceous event is a tick of its own and its name carries the age; on a phone it merges with a neighbour.
    if (!phone(page)) await expect(page.locator('[data-testid="life-tick"][aria-label*="66 Ma"]')).toHaveCount(1);
    else expect(counts.some((n) => n > 1)).toBe(true);
    await axe(page, '[data-testid="timeline-life"]');
    await axe(page, '[data-testid="deep-panel"]');
    await shot(page, info, `${lang}-69ma-panel`);
    expect(errors).toEqual([]);
  });
}

test('on a phone at 390 x 844 and 320 x 640 every part of the block can be scrolled into the sheet, and nothing sticks out sideways', async ({ page }) => {
  test.skip(!phone(page), 'a phone layout');
  for (const size of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
    await page.setViewportSize(size);
    await open(page, stageView(535, 'en'));
    await openDeepPanel(page);
    await page.getByTestId('life-toggle').click();
    await expect(page.getByTestId('life-row')).toHaveCount(30);
    const body = (await page.getByTestId('panel').locator('.panel-body').boundingBox())!;
    for (const id of ['life-heading', 'life-count', 'life-toggle', 'life-rule']) {
      const part = page.getByTestId(id);
      await part.scrollIntoViewIfNeeded();
      const box = (await part.boundingBox())!;
      expect(box.y, id).toBeGreaterThanOrEqual(body.y - 1);
      expect(box.y + box.height, id).toBeLessThanOrEqual(body.y + body.height + 1);
      expect(box.x, id).toBeGreaterThanOrEqual(body.x - 1);
      expect(box.x + box.width, id).toBeLessThanOrEqual(body.x + body.width + 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  }
});

test('a click on a tick moves the needle to the event and keeps focus in the row', async ({ page }) => {
  // 200 Myr around 66 Ma: its neighbours are far enough apart to stay single ticks even on a phone.
  await open(page, `t=${at(69)}&s=200000000&c=-100,35&z=3&lang=en`);
  const kpg = page.locator('[data-testid="life-tick"][aria-label*="66 Ma"]');
  await expect(kpg).toHaveCount(1);
  await kpg.focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => Number(await page.getByTestId('timeline-axis').getAttribute('aria-valuenow'))).toBeCloseTo(at(66), -3);
  await expect(page.getByTestId('life-tick').and(page.locator('[aria-label*="66 Ma"]'))).toBeFocused();
});

test('ticks are reachable by keyboard and the card is not a trap', async ({ page }) => {
  await open(page, wideView('en', 300));
  const first = page.getByTestId('life-tick').first();
  await first.focus();
  await expect(first).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('life-tick').first()).not.toBeFocused();
});

test('the file is requested once, and not before deep time shows', async ({ page }) => {
  const requests = requestsTo(page, LIFE);
  await open(page, 't=1500&s=200&lang=en');
  await expect(page.getByTestId('timeline-life')).toHaveCount(0);
  expect(requests).toEqual([]);
  await page.evaluate((h) => {
    window.location.hash = h;
  }, stageView(535, 'en'));
  await openDeepPanel(page);
  await expect(page.getByTestId('life-block')).toBeVisible();
  await page.evaluate((h) => {
    window.location.hash = h;
  }, stageView(300, 'en'));
  await mapIdle(page);
  await page.evaluate((h) => {
    window.location.hash = h;
  }, wideView('en'));
  await expect(page.getByTestId('timeline-life')).toBeVisible();
  expect(requests).toHaveLength(1);
});

test('a file that fails to load shows a notice with Retry, hides the ticks and the block, and leaves the card and the map alone', async ({ page }) => {
  await page.route(`**${LIFE}`, (route) => route.abort());
  await open(page, stageView(535, 'en'));
  const notice = page.getByTestId('life-notice');
  await expect(notice).toContainText(en['map.life.first.failed']);
  await openDeepPanel(page);
  await expect(page.getByTestId('life-block')).toHaveCount(0);
  await expect(page.getByTestId('timeline-life')).toHaveCount(0);
  await expect(page.getByTestId('deep-ladder')).toBeVisible();
  await page.unroute(`**${LIFE}`);
  await notice.getByRole('button', { name: en['map.retry'] }).click();
  await expect(page.getByTestId('life-block')).toBeVisible();
  await expect(page.getByTestId('life-notice')).toHaveCount(0);
});

test('a stage no group points at says so, names the extinction on its edge and shows no list', async ({ page }) => {
  const errors = pageErrors(page);
  await open(page, stageView(30, 'en'));
  await openDeepPanel(page);
  await expect(page.getByTestId('life-empty')).toHaveText(en['panel.life.empty']);
  await expect(page.getByTestId('life-heading').locator('[lang="en"]')).toHaveText('Rupelian');
  await expect(page.getByTestId('life-begins')).toContainText('33.9 Ma');
  await expect(page.getByTestId('life-list')).toHaveCount(0);
  await expect(page.getByTestId('life-notice')).toHaveCount(0);
  expect(errors).toEqual([]);
});
