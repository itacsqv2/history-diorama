import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { MAP_CLOSED, mapIdle, shot } from './map-helpers';

/**
 * Screen-reader announcements and reduced motion (#206, PRD-PLT-04): the date, resolution and projection are
 * announced in both languages, Play says its final date once, nothing glides with `prefers-reduced-motion:
 * reduce`, and the timeline stays keyboard operable.
 */

const catalogues = { en, it } as const;
/** How long a sentence or a map change may take to show: software WebGL can hold a busy machine's page for over 5 s. */
const SETTLES = 20_000;

const announce = (page: Page) => page.getByTestId('view-announce');

async function open(page: Page, hash: string, reducedMotion: 'reduce' | 'no-preference') {
  await page.emulateMedia({ reducedMotion });
  await page.goto(`/#${hash}`);
  await mapIdle(page);
}

/** Records every text the live region takes from here on, and returns a reader of the sentences, without the empty texts. */
async function recordSentences(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const region = document.querySelector('[data-testid="view-announce"]')!;
    const changes: string[] = [];
    (window as unknown as { __said: string[] }).__said = changes;
    new MutationObserver(() => changes.push(region.textContent ?? '')).observe(region, { childList: true, characterData: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { __said: string[] }).__said.filter(Boolean));
}

/**
 * The date as the page paints it for `ms`, or until `limit` frames ran: `frames` animation frames ran, and the axis's
 * `aria-valuenow` took `distinct` values among them. Read on each frame, so a slow software renderer gives fewer frames,
 * not fewer dates per frame.
 */
function datesPerFrame(page: Page, ms: number, limit = Infinity): Promise<{ frames: number; distinct: number }> {
  return page.evaluate(
    ([duration, most]) =>
      new Promise<{ frames: number; distinct: number }>((resolve) => {
        const seen = new Set<string | null>();
        const axis = document.querySelector('[data-testid="timeline-axis"]')!;
        const end = performance.now() + duration;
        let frames = 0;
        const tick = (now: number) => {
          frames += 1;
          seen.add(axis.getAttribute('aria-valuenow'));
          if (now < end && frames < most) requestAnimationFrame(tick);
          else resolve({ frames, distinct: seen.size });
        };
        requestAnimationFrame(tick);
      }),
    [ms, limit],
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
      .poll(async () => (await announce(page).textContent()) ?? '', { timeout: SETTLES, message: 'the live region says the new date' })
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
      .poll(async () => (await announce(page).textContent()) ?? '', { timeout: SETTLES })
      .toContain(c['timeline.res.centuries']);
  });

  test(`the projection change is announced (${lang})`, async ({ page }) => {
    await open(page, `t=1500&lang=${lang}`, 'no-preference');
    await page.getByTestId('projection-flat').click();
    await expect.poll(async () => (await announce(page).textContent()) ?? '', { timeout: SETTLES }).toBe(c['announce.projection.flat']);
    await page.getByTestId('projection-globe').click();
    await expect.poll(async () => (await announce(page).textContent()) ?? '', { timeout: SETTLES }).toBe(c['announce.projection.globe']);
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
    .poll(async () => (await announce(page).textContent()) ?? '', { timeout: SETTLES })
    .toMatch(/^Date \d+/);
  const said = (await announce(page).textContent()) ?? '';
  expect(said).toContain((await page.getByTestId('timeline-date').textContent())!);
  expect(Number.parseInt(said.slice(5), 10)).toBeGreaterThanOrEqual(Number.parseInt(at ?? '0', 10));
});

// The page opens on the last date the borders cover, and Play restarts one window earlier: each run ends on the date it began from.
test('on a link without t, Play says the last date at the end of each run (#330, #336)', async ({ page }) => {
  test.setTimeout(180_000); // two runs of 12 s, on a machine that may render slowly
  await open(page, 'lang=en', 'no-preference');
  await expect(page.getByTestId('timeline-date')).toHaveText('2024');
  const sentences = await recordSentences(page);
  const sentence = en['announce.date'].replace('{date}', '2024').replace('{resolution}', en['timeline.res.decades']);
  const play = page.getByTestId('timeline-play');
  for (const run of [1, 2]) {
    await play.click();
    await expect(play).toHaveAttribute('aria-label', en['timeline.pause']);
    await expect(play).toHaveAttribute('aria-label', en['timeline.play'], { timeout: 45_000 });
    await expect.poll(async () => (await sentences()).length, { timeout: SETTLES }).toBe(run);
    await page.waitForTimeout(1_500);
    expect(await sentences()).toEqual(Array(run).fill(sentence));
  }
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
    await expect.poll(fade, { timeout: SETTLES }).toBeGreaterThan(0);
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

  test('Play steps once a second instead of gliding', async ({ page }, info) => {
    await open(page, 't=1500&s=200&lang=en', 'reduce');
    await page.getByTestId('timeline-play').click();
    const reduced = await datesPerFrame(page, 2_500);
    await page.getByTestId('timeline-play').click();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.reload();
    await mapIdle(page);
    await page.getByTestId('timeline-play').click();
    // Counted in painted frames: a loaded machine painted only 5 or 6 in 2.5 s (#346).
    const gliding = await datesPerFrame(page, 6_000, 12);
    await page.getByTestId('timeline-play').click();
    console.log(`[motion ${info.project.name}] reduced ${reduced.distinct} dates in ${reduced.frames} frames, glide ${gliding.distinct} dates in ${gliding.frames} frames`);
    expect(reduced.distinct, 'a step per second: at most the start and three steps').toBeLessThanOrEqual(4);
    // A glide moves the date on every painted frame. While the map redraws each new date, SwiftShader paints about 6 frames a
    // second on the mobile project and 8 on desktop, so a fixed count of dates measured the renderer, not the glide.
    // A step per second gives at most 8 dates in the 6 s cap, so a glide turned into steps fails however few frames run.
    expect(gliding.distinct, 'a glide changes the date on most frames').toBeGreaterThanOrEqual(gliding.frames * 0.75);
    expect(gliding.distinct, 'more dates than a step per second can give').toBeGreaterThanOrEqual(9);
  });

  // Each step comes 1 s after the one before, longer than the announcer's pause, so this needs no slow machine (#336).
  test('Play says nothing between its steps, and the final date once when a key stops it', async ({ page }) => {
    await open(page, 't=1500&s=200&lang=en', 'reduce');
    await page.getByTestId('timeline-play').click();
    const texts = new Set<string>();
    const until = Date.now() + 3_500;
    while (Date.now() < until) {
      texts.add((await announce(page).textContent()) ?? '');
      await page.waitForTimeout(100);
    }
    expect([...texts]).toEqual(['']);
    await expect(page.getByTestId('timeline-date')).not.toHaveText('1500'); // it did step
    // An arrow key stops Play and moves the date: one sentence, for the date where it rests.
    await page.getByTestId('timeline-axis').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('timeline-play')).toHaveAttribute('aria-label', en['timeline.play']);
    const date = (await page.getByTestId('timeline-date').textContent())!;
    const sentence = en['announce.date'].replace('{date}', date).replace('{resolution}', en['timeline.res.decades']);
    await expect.poll(async () => (await announce(page).textContent()) ?? '', { timeout: SETTLES }).toBe(sentence);
  });

  // Both runs are paused before the first step, so they end on the date the page opened on (#336). The page's clock stands
  // still between the two clicks: the first step comes 1 s after Play, and a loaded machine can take longer (#346).
  test('each Play run is heard once, also when the date did not change', async ({ page }) => {
    await page.clock.install();
    await open(page, 't=1500&s=200&lang=en', 'reduce');
    // A minute ahead: `pauseAt` throws when the page has already passed that time.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 60_000);
    const sentences = await recordSentences(page);
    const sentence = en['announce.date'].replace('{date}', '1500').replace('{resolution}', en['timeline.res.decades']);
    const play = page.getByTestId('timeline-play');
    for (const run of [1, 2]) {
      await play.click();
      await expect(play).toHaveAttribute('aria-label', en['timeline.pause']);
      await play.click();
      await expect(play).toHaveAttribute('aria-label', en['timeline.play']);
      // The clock moves only here: past the announcer's pause, then on for long enough to hear a second sentence.
      await expect
        .poll(async () => {
          await page.clock.runFor(100);
          return (await sentences()).length;
        }, { timeout: 10_000 })
        .toBe(run);
      await page.clock.runFor(1_500);
      expect(await sentences()).toEqual(Array(run).fill(sentence));
    }
    await expect(page.getByTestId('timeline-date')).toHaveText('1500');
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
    await expect(page.getByTestId('timeline-date')).not.toHaveText('1500', MAP_CLOSED);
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
    await expect.poll(async () => (await announce(page).textContent()) ?? '', { timeout: SETTLES }).not.toBe('');
    const { violations } = await new AxeBuilder({ page }).analyze();
    const serious = violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
    expect(serious).toEqual([]);
  });
});
