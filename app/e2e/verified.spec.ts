import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { axePanel, openPanel } from './lists-helpers';
import { camera, mapIdle, pageErrors, shot } from './map-helpers';

/**
 * "Verified only" (#156, design 2, 3.3, 3.7, 3.8) on the real fixture build. The fixture build has no
 * `reviewed` event (the review file ships empty, #152); its only verified events are the three NOAA
 * earthquakes merged into Wikidata, which are `cross-checked`. The tests read the map through
 * `window.__events` and `window.__engine` (TESTING.md).
 */

const CONSTANTINOPLE = 'wd:Q1188930'; // 1509 earthquake, merged with NOAA 670
const CROSS_CHECKED = [CONSTANTINOPLE, 'wd:Q191293', 'wd:Q4549898'];
const VERIFIED = ['reviewed', 'cross-checked'];

type Reply = { query: { verified?: boolean }; load: { ready: boolean; failed: boolean }; markers: { id: string }[]; here: { id: string; verification: string }[]; meanwhile: { id: string; verification: string }[] };

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

function reply(page: Page): Promise<Reply | null> {
  return page.evaluate(() => (window as unknown as { __engine?: { reply: unknown } }).__engine?.reply as never);
}

/**
 * Waits for a real reply to a query with the flag as given, its data loaded and not failed, and returns
 * it. A missing reply, or one sent before the data loaded, never counts as "off" (review of 8e1c973).
 */
async function replyWith(page: Page, verified: boolean): Promise<Reply> {
  const settled = (r: Reply | null) => r !== null && r !== undefined && (r.query.verified === true) === verified && r.load.ready && !r.load.failed;
  await expect.poll(async () => settled(await reply(page)), { timeout: 30_000 }).toBe(true);
  return (await reply(page))!;
}

function hashL(page: Page): Promise<string | null> {
  return page.evaluate(() => new URLSearchParams(window.location.hash.slice(1)).get('l'));
}

/** The hash without `l`, the date and the camera, for the INV-1 checks. */
async function view(page: Page): Promise<{ hash: string; date: string | null; camera: { lng: number; lat: number; zoom: number } }> {
  const hash = await page.evaluate(() => window.location.hash.slice(1).split('&').filter((p) => !p.startsWith('l=')).join('&'));
  return { hash, date: await page.getByTestId('timeline-date').textContent(), camera: await camera(page) };
}

async function toggleVerified(page: Page): Promise<void> {
  const menu = page.getByTestId('layers-menu');
  if (!(await menu.isVisible())) await page.getByTestId('layers-open').click();
  await page.getByTestId('layer-verified').click();
}

async function axeAll(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).analyze();
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

for (const lang of ['en', 'it'] as const) {
  const c = (lang === 'it' ? it : en) as Record<string, string>;

  test(`the toggle keeps only verified events, writes l=verified, survives a reload and moves nothing (${lang}, INV-1)`, async ({ page }, info) => {
    const errors = pageErrors(page);
    // Milan at zoom 6 in 1509: unverified events on screen; Constantinople's earthquake off screen.
    await open(page, `t=1509&s=200&c=9.19,45.46&z=6&lang=${lang}`);
    const before = await replyWith(page, false);
    expect(before.markers.length + before.here.length, 'the view has unverified events').toBeGreaterThan(0);
    const start = await view(page);

    await toggleVerified(page);
    await expect(page.getByTestId('layer-verified')).toBeChecked();
    await expect(page.getByRole('checkbox', { name: c['layers.verified'] })).toHaveAccessibleDescription(c['layers.verifiedHint']);
    await expect.poll(() => hashL(page)).toBe('verified');
    const on = await replyWith(page, true);
    for (const m of on.markers) expect(CROSS_CHECKED).toContain(m.id);
    for (const r of [...on.here, ...on.meanwhile]) expect(VERIFIED).toContain(r.verification);
    expect(on.meanwhile.map((r) => r.id)).toContain(CONSTANTINOPLE);
    expect(await view(page)).toEqual(start);
    await axeAll(page);
    await shot(page, info, `verified-menu-${lang}`);

    // The panel: the filter line under each heading, the handle words, the filter's empty text for "Here"
    // and the earthquake under "Meanwhile".
    await page.keyboard.press('Escape');
    await openPanel(page);
    await expect(page.getByTestId('list-here-verified')).toHaveText(c['lists.verifiedOnly']);
    await expect(page.getByTestId('list-meanwhile-verified')).toHaveText(c['lists.verifiedOnly']);
    await expect(page.getByTestId('panel-area')).toContainText(c['lists.verifiedOnly']);
    await expect(page.getByTestId('list-here-empty')).toHaveText(c['lists.here.emptyVerified']);
    const rows = page.getByTestId('list-meanwhile').getByTestId('list-row');
    await expect(rows.first()).toBeVisible();
    for (const v of await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-verification')))) expect(VERIFIED).toContain(v);
    await expect(page.locator(`[data-testid="list-row"][data-id="${CONSTANTINOPLE}"]`)).toBeVisible();
    await axePanel(page);
    await shot(page, info, `verified-panel-${lang}`);

    // A reload keeps the filter.
    await page.reload();
    await mapIdle(page);
    await replyWith(page, true);
    await page.getByTestId('layers-open').click();
    await expect(page.getByTestId('layer-verified')).toBeChecked();

    // Off again: `l` goes, the unfiltered events come back for the same view.
    await page.getByTestId('layer-verified').click();
    await expect.poll(() => hashL(page)).toBeNull();
    const off = await replyWith(page, false);
    expect(off.markers.map((m) => m.id)).toEqual(before.markers.map((m) => m.id));
    expect(await view(page)).toEqual(start);
    expect(errors).toEqual([]);
  });

  test(`a window with no verified event says the filter emptied it, and how to undo it (${lang}, INV-3)`, async ({ page }, info) => {
    const errors = pageErrors(page);
    // 1450: no merged earthquake in the fixture build's window.
    await open(page, `t=1450&s=200&lang=${lang}&l=verified`);
    const on = await replyWith(page, true);
    expect(on.markers).toEqual([]);
    await openPanel(page);
    await expect(page.getByTestId('events-empty')).toHaveText(c['events.emptyVerified']);
    await expect(page.getByTestId('panel')).not.toContainText(c['events.empty']);
    // The live region outside the panel body says it too, so a closed panel is not silent.
    await expect(page.getByTestId('events-announce')).toHaveText(c['events.emptyVerified']);
    await axePanel(page);
    await shot(page, info, `verified-empty-${lang}`);
    expect(errors).toEqual([]);
  });
}

test('a hand edit of `l` turns the filter on and off without moving the map or the date', async ({ page }) => {
  await open(page, 't=1509&s=200&c=9.19,45.46&z=6&lang=en');
  await replyWith(page, false);
  const start = await view(page);
  await page.evaluate(() => {
    window.location.hash = `${window.location.hash}&l=verified`;
  });
  await replyWith(page, true);
  await page.getByTestId('layers-open').click();
  await expect(page.getByTestId('layer-verified')).toBeChecked();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    window.location.hash = window.location.hash.replace('&l=verified', '');
  });
  await replyWith(page, false);
  await page.getByTestId('layers-open').click();
  await expect(page.getByTestId('layer-verified')).not.toBeChecked();
  expect(await view(page)).toEqual(start);
});
