import AxeBuilder from '@axe-core/playwright';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page, type Route, type TestInfo } from '@playwright/test';
import en from '../src/i18n/en.json' with { type: 'json' };
import it from '../src/i18n/it.json' with { type: 'json' };
import { GUIDE_BASE, GUIDE_SECONDS, HINT_KEY, clock } from '../src/guide/guide';

/**
 * The video guide: the top bar button (the layers menu on phones), the lazy dialog, its captions, Escape and focus, the
 * first-visit hint and its memory, reduced motion, the `?guide` link, and the failure paths (chunk and video).
 *
 * The media live in R2, not in the build. The test serves small stand-ins from `app/e2e/fixtures/guide/` at `/data/guide/...`
 * (a 2-second synthetic video, a plain poster and one-cue caption files), so it stays offline. `GUIDE_MEDIA_DIR` points it at a folder
 * that `npm run guide:record` wrote instead, for screenshots with the real poster.
 */

type Lang = 'en' | 'it';
const catalogues: Record<Lang, Record<string, string>> = { en, it };
const FIXTURES = join(import.meta.dirname, 'fixtures', 'guide');
const MEDIA = process.env.GUIDE_MEDIA_DIR && existsSync(process.env.GUIDE_MEDIA_DIR) ? process.env.GUIDE_MEDIA_DIR : FIXTURES;
const TYPES: Record<string, string> = { webm: 'video/webm', vtt: 'text/vtt; charset=utf-8', webp: 'image/webp' };
const CHUNK = '**/assets/GuideDialog-*.js';

/** Serves the guide's media from MEDIA; the requests list every path asked for. */
async function serveGuide(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route(`**${GUIDE_BASE}**`, (route: Route) => {
    const name = new URL(route.request().url()).pathname.slice(GUIDE_BASE.length);
    asked.push(name);
    const file = join(MEDIA, name);
    if (!/^[\w.-]+$/.test(name) || !existsSync(file)) return route.fulfill({ status: 404, body: 'Not found.' });
    return route.fulfill({ status: 200, body: readFileSync(file), headers: { 'Content-Type': TYPES[name.split('.').pop()!] ?? 'application/octet-stream' } });
  });
  return asked;
}

async function open(page: Page, lang: Lang, path = '/'): Promise<void> {
  await page.goto(`${path}#t=1500&lang=${lang}`);
  await expect(page.getByTestId('map-controls')).toBeVisible({ timeout: 60_000 });
}

const phone = (info: TestInfo) => info.project.name === 'mobile';

/** Opens the guide the way the reader can on this screen; gives the control that must get focus back. */
async function openGuide(page: Page, info: TestInfo): Promise<string> {
  if (phone(info)) {
    await expect(page.getByTestId('guide-open')).toBeHidden();
    await page.getByTestId('layers-open').click();
    await page.getByTestId('guide-layers-open').click();
    return 'layers-open';
  }
  await page.getByTestId('guide-open').click();
  return 'guide-open';
}

async function seriousViolations(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
}

for (const lang of ['en', 'it'] as const) {
  test(`${lang}: the guide opens lazily, shows captions in the interface language, and Escape gives focus back`, async ({ page }, info) => {
    const c = catalogues[lang];
    const asked = await serveGuide(page);
    const chunks: string[] = [];
    page.on('request', (r) => /\/assets\/GuideDialog-/.test(r.url()) && chunks.push(r.url()));
    await open(page, lang);
    // Nothing of the guide loads before it opens: no chunk and no media byte.
    expect(chunks).toEqual([]);
    expect(asked).toEqual([]);

    const opener = await openGuide(page, info);
    const dialog = page.getByRole('dialog', { name: c['guide.title'] });
    await expect(dialog).toBeVisible();
    expect(chunks).toHaveLength(1);
    const video = page.getByTestId('guide-video');
    await expect(video).toHaveAttribute('poster', `${GUIDE_BASE}poster.webp`);
    await expect(video).toHaveAttribute('controls', '');
    await expect(video.locator('source')).toHaveAttribute('src', `${GUIDE_BASE}guide.webm`);
    await expect(video.locator('track')).toHaveCount(2);
    await expect(video.locator('track[default]')).toHaveAttribute('srclang', lang);
    // The captions of the interface language are on and loaded (readyState 2), the other track is off.
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => [...v.textTracks].map((t, i) => `${t.language}:${t.mode}:${(v.querySelectorAll('track')[i] as HTMLTrackElement).readyState}`).join(' ')))
      .toBe(lang === 'en' ? 'en:showing:2 it:disabled:0' : 'en:disabled:0 it:showing:2');
    expect(await video.evaluate((v: HTMLVideoElement) => v.autoplay)).toBe(true);
    // A working video shows no failure note.
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
    await expect(page.getByTestId('guide-video-failed')).toHaveCount(0);
    await expect(page.getByTestId('guide-close')).toHaveText(c['guide.close']);
    expect(await seriousViolations(page)).toEqual([]);
    await page.screenshot({ path: `test-results/shots/guide-${lang}-${info.project.name}.png` });

    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId(opener)).toBeFocused();

    // A second open renders from the loaded chunk at once; a fresh video is not taken for a failed one.
    await openGuide(page, info);
    await expect(dialog).toBeVisible();
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
    await expect(page.getByTestId('guide-video-failed')).toHaveCount(0);
    expect(chunks).toHaveLength(1);
  });
}

test('the close button closes the guide and gives focus back; Tab stays in the dialog', async ({ page }, info) => {
  await serveGuide(page);
  await open(page, 'en');
  const opener = await openGuide(page, info);
  await expect(page.getByTestId('guide')).toBeVisible();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest('[data-testid="guide"]'))).toBe(true);
  }
  await page.getByTestId('guide-close').click();
  await expect(page.getByTestId('guide')).toBeHidden();
  await expect(page.getByTestId(opener)).toBeFocused();
});

test('under reduced motion the video does not play by itself', async ({ page }, info) => {
  await serveGuide(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, 'it');
  await openGuide(page, info);
  const video = page.getByTestId('guide-video');
  await expect(video).toBeVisible();
  expect(await video.evaluate((v: HTMLVideoElement) => [v.autoplay, v.paused])).toEqual([false, true]);
});

test('the first-visit hint: dismissing it lasts across a reload, and so does opening the guide from it', async ({ page }, info) => {
  await serveGuide(page);
  await open(page, 'it');
  const hint = page.getByTestId('guide-hint');
  await expect(hint).toBeVisible();
  await expect(page.getByTestId('guide-hint-open')).toHaveText(it['guide.hint'].replace('{duration}', clock(GUIDE_SECONDS)));
  await expect(page.getByTestId('guide-hint-dismiss')).toHaveAccessibleName(it['guide.hintDismiss']);
  expect(await seriousViolations(page)).toEqual([]);
  await page.screenshot({ path: `test-results/shots/guide-hint-it-${info.project.name}.png` });
  await page.getByTestId('guide-hint-dismiss').click();
  await expect(hint).toHaveCount(0);
  // Focus is not lost with the hint: it moves to the guide's own way in.
  await expect(page.getByTestId(phone(info) ? 'layers-open' : 'guide-open')).toBeFocused();
  expect(await page.evaluate((k) => localStorage.getItem(k), HINT_KEY)).toBe('dismissed');
  await page.reload();
  await expect(page.getByTestId('map-controls')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('guide-hint')).toHaveCount(0);

  // A new visitor who opens the guide from the hint: the guide opens, focus comes back to the guide's way in, the hint is gone for good.
  await page.evaluate((k) => localStorage.removeItem(k), HINT_KEY);
  await page.reload();
  await expect(page.getByTestId('guide-hint')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('guide-hint-open').click();
  await expect(page.getByTestId('guide')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(phone(info) ? 'layers-open' : 'guide-open')).toBeFocused();
  await expect(page.getByTestId('guide-hint')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('map-controls')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('guide-hint')).toHaveCount(0);
});

test('a ?guide link opens the guide once and leaves the address clean', async ({ page }) => {
  await serveGuide(page);
  await open(page, 'en', '/?guide');
  await expect(page.getByRole('dialog', { name: en['guide.title'] })).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('guide')).toBeHidden();
  await expect(page.getByTestId('guide-hint')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('map-controls')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('guide')).toHaveCount(0);
});

test('a chunk that fails to load shows Retry, and Retry opens the guide', async ({ page }, info) => {
  await serveGuide(page);
  await page.route(CHUNK, (route) => route.abort('failed'));
  await open(page, 'en');
  const opener = await openGuide(page, info);
  await expect(page.getByTestId('guide-failed')).toBeVisible();
  await expect(page.getByTestId('guide-failed').getByRole('alert')).toHaveText(en['panel.lazyFailed']);
  await expect(page.getByTestId('map-area')).toBeVisible();
  await page.unroute(CHUNK);
  await page.getByTestId('guide-retry').click();
  await expect(page.getByTestId('guide')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(opener)).toBeFocused();
});

test('a video that does not load says so in the dialog', async ({ page }, info) => {
  await page.route(`**${GUIDE_BASE}**`, (route) => route.fulfill({ status: 404, body: 'Not found.' }));
  await open(page, 'en');
  await openGuide(page, info);
  const video = page.getByTestId('guide-video');
  await expect(video).toBeVisible();
  // NETWORK_NO_SOURCE (3): the browser gave up on every source.
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.networkState), { timeout: 15_000 }).toBe(3);
  await expect(page.getByTestId('guide-video-failed')).toHaveText(en['guide.videoFailed']);
});
