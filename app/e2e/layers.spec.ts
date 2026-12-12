import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { camera, jump, mapIdle, pageErrors, politiesAt, serveReference, setDate } from './map-helpers';

/**
 * Turning map layers on and off (#62, PRD-GEO-06, PRD-NAV-06, AC-12 layers part). The menu sits in the top
 * bar on every screen. The tests read the map through `window.__map`, `window.__events` and
 * `window.__engine` (TESTING.md), and the events on the real fixture build. The modern reference is the
 * synthetic Milan archive routed in, as in `reference.spec.ts`.
 */

const LAYERS = ['borders', 'events', 'places', 'reference'] as const;
type LayerId = (typeof LAYERS)[number];
const MILAN: [number, number] = [9.19, 45.4642];

type MapHandle = {
  getStyle(): { layers: { id: string }[] };
  getLayoutProperty(id: string, name: string): unknown;
  queryRenderedFeatures(g: unknown, o: { layers: string[] }): unknown[];
};
type EventsState = { sent: number; markers: unknown[] };

/** The layer IDs each toggle owns, as `app/src/map/visibility.ts` sorts them. */
const OWNS: Record<LayerId, string> = {
  borders: '^(polity-(fill|line|agg|label)@|land-unrecorded$|not-loaded$)',
  events: '^event-',
  places: '^place-',
  reference: '^ref-',
};
const owns = (group: LayerId) => (id: string) => new RegExp(OWNS[group]).test(id);

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

/** Every layer on the map with its visibility, `visible` when unset. */
function visibility(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const map = window.__map as unknown as MapHandle;
    return Object.fromEntries(map.getStyle().layers.map((l) => [l.id, String(map.getLayoutProperty(l.id, 'visibility') ?? 'visible')]));
  });
}

/** The layers of `group` on the map now, and whether each is hidden. Fails when the group has none. */
async function groupHidden(page: Page, group: LayerId): Promise<boolean> {
  const all = await visibility(page);
  const ids = Object.keys(all).filter(owns(group));
  expect(ids.length, `${group} has layers on the map`).toBeGreaterThan(0);
  const hidden = ids.filter((id) => all[id] === 'none');
  expect(hidden.length === 0 || hidden.length === ids.length, `${group}: ${hidden.join(', ')} of ${ids.join(', ')}`).toBe(true);
  return hidden.length === ids.length;
}

/** How many features the layers of `group` draw now. */
function drawnCount(page: Page, group: LayerId): Promise<number> {
  return page.evaluate((pattern) => {
    const map = window.__map as unknown as MapHandle;
    const layers = map.getStyle().layers.map((l) => l.id).filter((id) => new RegExp(pattern).test(id));
    return layers.length ? map.queryRenderedFeatures(undefined, { layers }).length : 0;
  }, OWNS[group]);
}

function events(page: Page): Promise<EventsState> {
  return page.evaluate(() => {
    const e = window.__events as unknown as EventsState;
    return { sent: e.sent, markers: [...e.markers] };
  });
}

/** The hash keys of the view other than `l`, for the INV-1 checks. */
async function view(page: Page): Promise<{ hash: Record<string, string>; date: string; camera: { lng: number; lat: number; zoom: number } }> {
  const hash = Object.fromEntries(
    (await page.evaluate(() => window.location.hash.slice(1)))
      .split('&')
      .map((p) => p.split('='))
      .filter(([k]) => k !== 'l'),
  ) as Record<string, string>;
  return { hash, date: (await page.getByTestId('timeline-date').textContent()) ?? '', camera: await camera(page) };
}

async function hashL(page: Page): Promise<string | null> {
  return page.evaluate(() => new URLSearchParams(window.location.hash.slice(1)).get('l'));
}

async function toggle(page: Page, id: LayerId): Promise<void> {
  const menu = page.getByTestId('layers-menu');
  if (!(await menu.isVisible())) await page.getByTestId('layers-open').click();
  await page.getByTestId(`layer-${id}`).click();
}

async function axe(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } }).analyze();
  const serious = violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
  expect(serious).toEqual([]);
}

async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: `test-results/shots/${name}-${info.project.name}.png` });
}

for (const lang of ['en', 'it'] as const) {
  const c = (lang === 'it' ? it : en) as Record<string, string>;

  test(`the menu lists the four layers, all on, is reached and worked by keyboard, and passes axe (${lang})`, async ({ page }, info) => {
    const errors = pageErrors(page);
    await open(page, `t=1500&s=200&lang=${lang}`);
    const button = page.getByRole('button', { name: c['layers.open'] });
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('layers-menu')).toBeHidden();

    // Tab reaches the button from the credits button before it; Enter opens the menu, focus stays.
    await page.getByTestId('credits-open').focus();
    await page.keyboard.press('Tab');
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    const group = page.getByRole('group', { name: c['layers.label'] });
    await expect(group).toBeVisible();
    for (const id of LAYERS) await expect(group.getByRole('checkbox', { name: c[`layers.${id}`] })).toBeChecked();
    await axe(page);
    await shot(page, info, `layers-menu-open-${lang}`);

    // Tab walks the four checkboxes in order; Space turns one off.
    for (const id of LAYERS) {
      await page.keyboard.press('Tab');
      await expect(page.getByTestId(`layer-${id}`)).toBeFocused();
    }
    await page.keyboard.press('Space');
    await expect(page.getByTestId('layer-reference')).not.toBeChecked();
    await expect.poll(() => hashL(page)).toBe('-reference');
    await page.keyboard.press('Space');
    await expect.poll(() => hashL(page)).toBeNull();

    // Escape closes the menu and gives focus back to its button.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('layers-menu')).toBeHidden();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toBeFocused();
    await axe(page);
    expect(errors).toEqual([]);
  });
}

test('the menu closes on Escape and on a tap or click outside it, leaving the map as it was', async ({ page }, info) => {
  await open(page, 't=1500&s=200&lang=en');
  const button = page.getByTestId('layers-open');
  const menu = page.getByTestId('layers-menu');
  const tap = async (testId: string) => {
    if (info.project.name === 'mobile') await page.getByTestId(testId).tap();
    else await page.getByTestId(testId).click();
  };

  await tap('layers-open');
  await expect(menu).toBeVisible();
  await tap('layer-events');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  await tap('layers-open');
  await expect(menu).toBeVisible();
  const before = await view(page);
  // A tap on the wordmark, outside the menu, closes it and does nothing else.
  if (info.project.name === 'mobile') await page.locator('.wordmark').tap();
  else await page.locator('.wordmark').click();
  await expect(menu).toBeHidden();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(await view(page)).toEqual(before);
  // The button toggles it too.
  await tap('layers-open');
  await expect(menu).toBeVisible();
  await tap('layers-open');
  await expect(menu).toBeHidden();
});

test('events off removes the markers and stops event queries; on restores them without moving the map or the date (INV-1)', async ({ page }, info) => {
  const errors = pageErrors(page);
  await open(page, 't=1500&s=200&c=10,45&z=3&lang=en');
  await page.waitForFunction(() => !!window.__events && (window.__events as unknown as EventsState).markers.length > 0, null, { timeout: 30_000 });
  await mapIdle(page);
  await expect.poll(() => drawnCount(page, 'events'), { timeout: 30_000 }).toBeGreaterThan(0);
  const markersOn = (await events(page)).markers;
  const start = await view(page);

  await toggle(page, 'events');
  await expect(page.getByTestId('layer-events')).not.toBeChecked();
  await mapIdle(page);
  expect(await groupHidden(page, 'events')).toBe(true);
  expect(await drawnCount(page, 'events')).toBe(0);
  await expect.poll(() => hashL(page)).toBe('-events');
  expect(await view(page)).toEqual(start);

  // While off, a camera move and a date change send no event query.
  const sentOff = (await events(page)).sent;
  await jump(page, [12, 43], 4);
  await setDate(page, '1510');
  await setDate(page, '1500');
  await mapIdle(page);
  await page.waitForTimeout(400); // longer than the 120 ms throttle and the 150 ms URL write
  expect((await events(page)).sent).toBe(sentOff);
  await jump(page, [10, 45], 3);
  await expect.poll(async () => (await view(page)).hash).toEqual(start.hash);
  const offView = await view(page);

  // On again: the markers return for the same view, and nothing moves.
  await toggle(page, 'events');
  await expect.poll(async () => (await events(page)).sent).toBeGreaterThan(sentOff);
  await expect.poll(() => drawnCount(page, 'events'), { timeout: 30_000 }).toBeGreaterThan(0);
  await mapIdle(page);
  expect(await groupHidden(page, 'events')).toBe(false);
  expect((await events(page)).markers).toEqual(markersOn);
  await expect.poll(() => hashL(page)).toBeNull();
  expect(await view(page)).toEqual(offView);
  await shot(page, info, 'layers-events-on');
  expect(errors).toEqual([]);
});

test('borders off hides fills, outlines, names and the "no polity recorded" stipple together; on shows them again', async ({ page }, info) => {
  await open(page, 't=1500&s=200&lang=en');
  await politiesAt(page, 1500);
  expect(await drawnCount(page, 'borders')).toBeGreaterThan(0);
  await expect(page.getByTestId('map-legend')).toContainText(en['legend.unrecorded']);
  const start = await view(page);

  await toggle(page, 'borders');
  await mapIdle(page);
  const all = await visibility(page);
  for (const base of ['polity-fill@', 'polity-line@', 'polity-agg@', 'polity-label@']) {
    const ids = Object.keys(all).filter((id) => id.startsWith(base));
    expect(ids.length, base).toBeGreaterThan(0);
    for (const id of ids) expect(all[id], id).toBe('none');
  }
  expect(all['land-unrecorded']).toBe('none');
  expect(all['land-edge']).toBe('visible');
  expect(await drawnCount(page, 'borders')).toBe(0);
  // The legend names nothing the map no longer draws.
  await expect(page.getByTestId('map-legend')).toBeHidden();
  await expect.poll(() => hashL(page)).toBe('-borders');
  expect(await view(page)).toEqual(start);
  await shot(page, info, 'layers-borders-off');

  await toggle(page, 'borders');
  await mapIdle(page);
  expect(await groupHidden(page, 'borders')).toBe(false);
  await expect.poll(() => drawnCount(page, 'borders'), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(page.getByTestId('map-legend')).toContainText(en['legend.unrecorded']);
  expect(await view(page)).toEqual(start);
});

test('places and the modern reference turn off and on at Milan; a hidden reference is not credited', async ({ page, context }) => {
  await serveReference(context);
  await open(page, `t=1500&s=200&c=${MILAN.join(',')}&z=13&lang=en`);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __reference?: { shown: boolean } }).__reference?.shown ?? false), { timeout: 30_000 }).toBe(true);
  await mapIdle(page);
  await expect.poll(() => drawnCount(page, 'places'), { timeout: 30_000 }).toBeGreaterThan(0);
  expect(await drawnCount(page, 'reference')).toBeGreaterThan(0);
  await expect(page.getByTestId('attribution-reference')).toBeVisible();
  await expect(page.getByTestId('legend-reference')).toBeVisible();

  await toggle(page, 'places');
  await mapIdle(page);
  expect(await groupHidden(page, 'places')).toBe(true);
  expect(await drawnCount(page, 'places')).toBe(0);
  expect(await groupHidden(page, 'reference')).toBe(false);

  await toggle(page, 'reference');
  await mapIdle(page);
  expect(await groupHidden(page, 'reference')).toBe(true);
  expect(await drawnCount(page, 'reference')).toBe(0);
  await expect(page.getByTestId('attribution-reference')).toHaveCount(0);
  await expect(page.getByTestId('legend-reference')).toHaveCount(0);
  await expect.poll(() => hashL(page)).toBe('-places,-reference');

  await toggle(page, 'places');
  await toggle(page, 'reference');
  await mapIdle(page);
  await expect.poll(() => drawnCount(page, 'places'), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect.poll(() => drawnCount(page, 'reference'), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(page.getByTestId('attribution-reference')).toBeVisible();
  await expect.poll(() => hashL(page)).toBeNull();
});

test('a link restores the layers: they open off, no event query is sent, and the menu shows them unchecked (AC-12)', async ({ page }) => {
  const errors = pageErrors(page);
  await open(page, 't=1500&s=200&lang=it&l=-borders,-events');
  await page.waitForFunction(() => !!window.__events, null, { timeout: 30_000 });
  await page.waitForTimeout(400);
  expect((await events(page)).sent).toBe(0);
  expect(await groupHidden(page, 'borders')).toBe(true);
  expect(await groupHidden(page, 'events')).toBe(true);
  await page.getByTestId('layers-open').click();
  await expect(page.getByTestId('layer-borders')).not.toBeChecked();
  await expect(page.getByTestId('layer-events')).not.toBeChecked();
  await expect(page.getByTestId('layer-places')).toBeChecked();
  await expect(page.getByTestId('layer-reference')).toBeChecked();
  // The link keeps its `l` as written.
  expect(await hashL(page)).toBe('-borders,-events');
  expect(errors).toEqual([]);
});

test('an unknown layer ID is ignored and an invalid value falls back to the default, removing `l`', async ({ page }) => {
  await open(page, 't=1500&s=200&lang=en&l=-events,-terrain');
  expect(await groupHidden(page, 'events')).toBe(true);
  expect(await groupHidden(page, 'borders')).toBe(false);

  await open(page, 't=1500&s=200&lang=en&l=-events,-events');
  await expect.poll(() => hashL(page)).toBeNull();
  expect(await page.evaluate(() => window.location.hash)).toBe('#t=1500&s=200&lang=en');
  expect(await groupHidden(page, 'events')).toBe(false);
  expect(await groupHidden(page, 'borders')).toBe(false);

  // A hand edit follows a valid `l`, and an invalid one is removed; the map and the date stay.
  const start = await view(page);
  await page.evaluate(() => (window.location.hash = '#t=1500&s=200&lang=en&l=-borders'));
  await expect.poll(() => groupHidden(page, 'borders')).toBe(true);
  await page.evaluate(() => (window.location.hash = '#t=1500&s=200&lang=en&l=!!'));
  await expect.poll(() => groupHidden(page, 'borders')).toBe(false);
  await expect.poll(() => hashL(page)).toBeNull();
  await mapIdle(page);
  expect((await view(page)).camera).toEqual(start.camera);
  expect((await view(page)).date).toEqual(start.date);
});
