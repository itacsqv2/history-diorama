import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { mapIdle, shot } from './map-helpers';

/**
 * Screen-reader announcements and reduced motion (#206, PRD-PLT-04): the date, resolution and projection are
 * announced in both languages, Play says its final date once, nothing glides with `prefers-reduced-motion:
 * reduce`, and the timeline stays keyboard operable.
 */

const catalogues = { en, it } as const;
const announce = (page: Page) => page.getByTestId('view-announce');

async function open(page: Page, hash: string, reducedMotion: 'reduce' | 'no-preference') {
  await page.emulateMedia({ reducedMotion });
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

/** The distinct values of the axis's `aria-valuenow` seen every 40 ms for `ms`, read inside the page. */
function distinctDates(page: Page, ms: number): Promise<number> {
  return page.evaluate(
    (duration) =>
      new Promise<number>((resolve) => {
        const seen = new Set<string | null>();
        const axis = document.querySelector('[data-testid="timeline-axis"]')!;
        const timer = setInterval(() => seen.add(axis.getAttribute('aria-valuenow')), 40);
        setTimeout(() => {
          clearInterval(timer);
          resolve(seen.size);
        }, duration);
      }),
    ms,
  );
}

for (const lang of ['en', 'it'] as const) {
  const c = catalogues[lang];

  test(`a date change is announced with its resolution (${lang})`, async ({ page }, info) => {
    await open(page, `t=1500&s=200&lang=${lang}`, 'no-preference');
    await expect(announce(page)).toHaveAttribute('aria-live', 'polite');
    await expect(announce(page)).toHaveAttribute('role', 'status');
    await expect(announce(page)).toHaveText(''); // nothing is said on load
    await page.getByTestId('timeline-axis').focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    const decades = c['timeline.res.decades'];
    const sentence = c['announce.date'].replace('{resolution}', decades);
    await expect
      .poll(async () => (await announce(page).textContent()) ?? '', { timeout: 5_000, message: 'the live region says the new date' })
      .toMatch(new RegExp(`^${sentence.replace('{date}', '14\\d\\d')}$`));
    await shot(page, info, `announce-date-${lang}`);
  });

  test(`a window change that crosses a resolution is announced (${lang})`, async ({ page }) => {
    await open(page, `t=1500&s=200&lang=${lang}`, 'no-preference');
    await page.getByTestId('timeline-axis').focus();
    await page.keyboard.press('-'); // zoom out by 1.5: 300 years, still decades
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    await expect
      .poll(async () => (await announce(page).textContent()) ?? '', { timeout: 5_000 })
      .toContain(c['timeline.res.centuries']);
  });

  test(`the projection change is announced (${lang})`, async ({ page }) => {
    await open(page, `t=1500&lang=${lang}`, 'no-preference');
    await page.getByTestId('projection-flat').click();
    await expect.poll(async () => (await announce(page).textContent()) ?? '', { timeout: 5_000 }).toBe(c['announce.projection.flat']);
    await page.getByTestId('projection-globe').click();
    await expect.poll(async () => (await announce(page).textContent()) ?? '', { timeout: 5_000 }).toBe(c['announce.projection.globe']);
  });
}

test('a language switch alone announces nothing', async ({ page }) => {
  await open(page, 't=1500&s=200&lang=en', 'no-preference');
  await page.getByTestId('lang-it').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'it');
  await page.waitForTimeout(1_200);
  await expect(announce(page)).toHaveText('');
});

test('Play announces its final date once, when it stops, not every step', async ({ page }) => {
  await open(page, 't=1500&s=200&lang=en', 'no-preference');
  await page.getByTestId('timeline-play').click();
  const texts = new Set<string>();
  const until = Date.now() + 2_500;
  while (Date.now() < until) {
    texts.add((await announce(page).textContent()) ?? '');
    await page.waitForTimeout(100);
  }
  expect([...texts]).toEqual(['']); // nothing is said while the date runs
  const at = await page.getByTestId('timeline-date').textContent();
  await page.getByTestId('timeline-play').click();
  await expect
    .poll(async () => (await announce(page).textContent()) ?? '', { timeout: 5_000 })
    .toMatch(/^Date \d+/);
  const said = (await announce(page).textContent()) ?? '';
  expect(said).toContain((await page.getByTestId('timeline-date').textContent())!);
  expect(Number.parseInt(said.slice(5), 10)).toBeGreaterThanOrEqual(Number.parseInt(at ?? '0', 10));
});

test.describe('reduced motion', () => {
  test('the label fade is off from the start and stays off after the date moves', async ({ page }) => {
    await open(page, 't=1500&s=200&lang=en', 'reduce');
    const fade = () => page.evaluate(() => (window as unknown as { __map: { _fadeDuration: number } }).__map._fadeDuration);
    expect(await fade()).toBe(0);
    await page.getByTestId('timeline-axis').focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(700); // past `REST_MS`
    expect(await fade()).toBe(0);
  });

  test('without the setting the fade comes back after the date rests (the control for the test above)', async ({ page }) => {
    await open(page, 't=1500&s=200&lang=en', 'no-preference');
    const fade = () => page.evaluate(() => (window as unknown as { __map: { _fadeDuration: number } }).__map._fadeDuration);
    await page.getByTestId('timeline-axis').focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(fade, { timeout: 5_000 }).toBeGreaterThan(0);
  });

  test('a camera move lands at once; without the setting it takes its time', async ({ page }) => {
    await open(page, 't=1500&c=10.25,45.25&z=4&lang=en', 'reduce');
    const zoomAfterEase = () =>
      page.evaluate(() => {
        const map = (window as unknown as { __map: { getZoom(): number; easeTo(o: object): void; stop(): void } }).__map;
        const before = map.getZoom();
        map.easeTo({ zoom: before + 1, duration: 2_000 });
        const after = map.getZoom();
        map.stop();
        return after - before;
      });
    expect(await zoomAfterEase()).toBeCloseTo(1, 6);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await zoomAfterEase()).toBeLessThan(0.5);
  });

  test('no CSS animation or transition runs while the date and the panel change', async ({ page }) => {
    await open(page, 't=1500&s=200&lang=en', 'reduce');
    const running = () => page.evaluate(() => document.getAnimations().length);
    await page.getByTestId('timeline-axis').focus();
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('ArrowRight');
      expect(await running()).toBe(0);
    }
    await page.getByTestId('panel-toggle').click();
    expect(await running()).toBe(0);
    await page.getByTestId('panel-toggle').click();
    expect(await running()).toBe(0);
  });

  test('Play steps once a second instead of gliding', async ({ page }) => {
    await open(page, 't=1500&s=200&lang=en', 'reduce');
    await page.getByTestId('timeline-play').click();
    const reduced = await distinctDates(page, 2_500);
    await page.getByTestId('timeline-play').click();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.reload();
    await mapIdle(page);
    await page.getByTestId('timeline-play').click();
    const gliding = await distinctDates(page, 2_500);
    await page.getByTestId('timeline-play').click();
    expect(reduced, 'a step per second: at most the start and three steps').toBeLessThanOrEqual(4);
    expect(gliding, 'a glide changes the date on most samples').toBeGreaterThanOrEqual(15);
  });

  test('the timeline stays keyboard operable', async ({ page }, info) => {
    await open(page, 't=1500&s=200&lang=it', 'reduce');
    const axis = page.getByTestId('timeline-axis');
    await axis.focus();
    const before = Number(await axis.getAttribute('aria-valuenow'));
    await page.keyboard.press('PageDown');
    await expect.poll(async () => Number(await axis.getAttribute('aria-valuenow'))).not.toBe(before);
    await page.keyboard.press('+');
    await page.keyboard.press('Home');
    await expect(page.getByTestId('timeline-date')).not.toHaveText('1500');
    await page.getByTestId('timeline-play').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('timeline-play')).toHaveAttribute('aria-label', it['timeline.pause']);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('timeline-play')).toHaveAttribute('aria-label', it['timeline.play']);
    await shot(page, info, 'reduced-motion-timeline');
  });

  test('no serious or critical axe violation with the announcer and reduced motion', async ({ page }) => {
    await open(page, 't=1500&s=200&lang=en', 'reduce');
    await page.getByTestId('timeline-axis').focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await announce(page).textContent()) ?? '').not.toBe('');
    const { violations } = await new AxeBuilder({ page }).analyze();
    const serious = violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
    expect(serious).toEqual([]);
  });
});
