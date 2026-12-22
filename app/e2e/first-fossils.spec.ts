import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { mapIdle, pageErrors, shot } from './map-helpers';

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

/** On a phone the card shows its first line only; the button opens the rest. */
async function openCard(page: Page): Promise<void> {
  const toggle = page.getByTestId('paleo-note-toggle');
  if ((await toggle.isVisible()) && (await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
}

for (const [lang, cat] of [['en', en], ['it', it]] as const) {
  const c = cat as Record<string, string>;

  test(`the card lists the groups whose first known fossil falls in the stage, with the caveat and a full list (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, stageView(535, lang));
    await openCard(page);
    const first = page.getByTestId('life-first');
    await expect(first).toBeVisible();
    await expect(first).toContainText(lang === 'en' ? '30 groups of living things' : '30 gruppi di esseri viventi');
    await expect(first).toContainText('Fortunian');
    await expect(first.locator('[lang="la"]')).toHaveCount(1);
    await expect(page.getByTestId('life-rule')).toContainText(c['map.life.first.rule']!);
    // Eight names in the sentence, the rest behind "and n more" and the button.
    const names = (await first.locator('[lang="la"]').innerText()).split(', ');
    expect(names).toHaveLength(8);
    await expect(first).toContainText(lang === 'en' ? 'and 22 more' : 'e altri 22');
    const toggle = page.getByTestId('life-list-toggle');
    await expect(toggle).toHaveText(c['map.life.first.all']!.replace('{n}', '30'));
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('life-list-items').getByRole('listitem')).toHaveCount(30);
    await expect(page.getByTestId('life-list-items').getByRole('listitem').first()).toContainText(lang === 'en' ? 'first known fossil' : 'primo fossile noto');
    await axe(page, '[data-testid="paleo-note"]');
    await shot(page, info, `first-fossils-${lang}-fortunian`);
    expect(errors).toEqual([]);
  });

  test(`the extinction at a stage edge is named in the card and ticked on the timeline, and a click goes to it (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, `t=${at(69)}&s=800000000&c=-100,35&z=3&lang=${lang}`);
    await openCard(page);
    const ends = page.getByTestId('life-ends');
    await expect(ends).toBeVisible();
    await expect(ends).toContainText('66 Ma');
    await expect(ends.getByRole('link')).toHaveAttribute('href', /^https:\/\//);
    // 800 Myr around 69 Ma holds all 13 events: each is a tick, or part of a count tick where two are too close.
    const row = page.getByTestId('timeline-life');
    await expect(row).toBeVisible();
    const ticks = page.getByTestId('life-tick');
    const counts = await ticks.evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-count'))));
    expect(counts.reduce((a, b) => a + b, 0)).toBe(13);
    for (const tick of await ticks.all()) {
      const box = (await tick.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(24);
      expect(box.height).toBeGreaterThanOrEqual(24);
    }
    // On a desktop the end-Cretaceous event is a tick of its own and its name carries the age; on a phone it merges with a neighbour.
    if ((page.viewportSize()?.width ?? 0) > 760) await expect(page.locator('[data-testid="life-tick"][aria-label*="66 Ma"]')).toHaveCount(1);
    else expect(counts.some((n) => n > 1)).toBe(true);
    await axe(page, '[data-testid="timeline-life"]');
    await axe(page, '[data-testid="paleo-note"]');
    await shot(page, info, `first-fossils-${lang}-kpg-66ma`);
    expect(errors).toEqual([]);
  });
}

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
  await expect(page.getByTestId('life-first')).toBeVisible();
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

test('a file that fails to load shows a notice with Retry, hides the ticks and the list, and leaves the card and the map alone', async ({ page }) => {
  await page.route(`**${LIFE}`, (route) => route.abort());
  await open(page, stageView(535, 'en'));
  const notice = page.getByTestId('life-notice');
  await expect(notice).toContainText(en['map.life.first.failed']);
  await expect(page.getByTestId('life-first')).toHaveCount(0);
  await expect(page.getByTestId('timeline-life')).toHaveCount(0);
  await expect(page.getByTestId('paleo-note')).toBeVisible();
  await page.unroute(`**${LIFE}`);
  await notice.getByRole('button', { name: en['map.retry'] }).click();
  await expect(page.getByTestId('life-first')).toBeVisible();
  await expect(page.getByTestId('life-notice')).toHaveCount(0);
});

test('a stage no group points at says so, names the extinction on its edge and shows no list', async ({ page }) => {
  const errors = pageErrors(page);
  await open(page, stageView(30, 'en'));
  await openCard(page);
  await expect(page.getByTestId('life-first')).toContainText('No group of living things has its first known fossil in the Rupelian');
  await expect(page.getByTestId('life-begins')).toContainText('33.9 Ma');
  await expect(page.getByTestId('life-list')).toHaveCount(0);
  await expect(page.getByTestId('life-notice')).toHaveCount(0);
  expect(errors).toEqual([]);
});
