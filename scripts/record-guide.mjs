#!/usr/bin/env node
/**
 * Records the video guide (how to move around DIORAMA) from the real app, then writes every file the guide needs.
 *
 *   npm run guide:record -- [--base <url>] [--out <folder>] [--lang it] [--encode-only] [--headed]
 *
 * - **Base.** The live site by default (`https://diorama.chscq.info`), read-only: a local build carries only the test
 *   fixtures, and the guide must show real borders, events, photos and journeys. `--base http://localhost:4173` records a
 *   local build instead. The script only loads pages and clicks; it never writes anywhere but `--out`.
 * - **Recording.** Chromium on the real GPU (ANGLE/D3D11, as the `desktop-gpu` project), 1440×900, Italian interface, with a
 *   visible cursor highlight and eased, human-paced moves. The scenario runs twice in one persistent profile: the first run
 *   fills the HTTP cache and is thrown away, so the recorded run shows no tile or photo still loading.
 * - **Files** (in `--out`, default `guide-out/`, ignored by git):
 *   `guide.webm` (VP9, no audio), `guide.it.vtt`, `guide.en.vtt` (timed from the scene marks), `poster.webp`,
 *   `scenes.json` (the marks), and `guide.mp4` (H.264) only when an `ffmpeg` with libx264 is on the PATH. It also writes the
 *   README's `docs/media/guide-preview.webp` (a 12-second loop) and `docs/media/guide-poster.webp`.
 * - **Encoding.** Playwright's own ffmpeg (VP9 and PNG only) trims and re-encodes the raw recording; the pinned Pillow of
 *   the pipeline venv (`scripts/guide-images.py`) writes the WebP images. `--encode-only` redoes this from the last raw file.
 *
 * The coordinator uploads the files to R2 under `guide/<GUIDE_VERSION>/` (`app/src/guide/guide.ts`); see
 * docs/DEPLOY-CLOUDFLARE.md, "The video guide".
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const SIZE = { width: 1440, height: 900 };
/** Target size of `guide.webm`: under 12 MB for about 90 seconds. */
const VIDEO_KBPS = 950;
/** The README loop: where it starts in the trimmed video, and how long it lasts. */
const PREVIEW = { from: 'borders', seconds: 12, fps: 8, width: 720 };
/** The frame of the poster: a moment that shows the map, the timeline and the open panel. */
const POSTER_AT = 'meanwhile';

/**
 * The captions, one per step of the scenario, in both languages. A cue starts at its mark and ends at the next one. The
 * interface is Italian, so the English text names each Italian control with its English name.
 */
export const CUES = [
  { id: 'intro', it: 'DIORAMA: la mappa del mondo con il tempo come quarta dimensione.', en: 'DIORAMA: the world map with time as a fourth dimension.' },
  { id: 'drag', it: '1 · La linea del tempo. Trascinala per cambiare anno.', en: '1 · The timeline. Drag it to change the year.' },
  { id: 'zoom-time', it: 'La rotella sulla linea del tempo stringe o allarga il periodo.', en: 'The mouse wheel on the timeline narrows or widens the period.' },
  { id: 'play', it: 'Riproduci fa scorrere gli anni; premi di nuovo per fermarli.', en: 'Play (Riproduci) runs the years; press it again to stop.' },
  { id: 'zoom-map', it: '2 · La mappa. Rotella o pizzico per ingrandire.', en: '2 · The map. Wheel or pinch to zoom in.' },
  { id: 'pan', it: 'Trascina per spostarti.', en: 'Drag to move around.' },
  { id: 'borders', it: 'I confini cambiano con l’anno. Clicca la data per scriverne uno.', en: 'The borders change with the year. Click the date to type one.' },
  { id: 'event', it: '3 · Clicca un evento sulla mappa.', en: '3 · Click an event on the map.' },
  { id: 'panel', it: 'Il pannello mostra data, luogo, foto e fonti.', en: 'The panel shows the date, the place, photos and sources.' },
  { id: 'expand', it: '4 · Espandi allarga il pannello.', en: '4 · Expand (Espandi) widens the panel.' },
  { id: 'meanwhile', it: '«Nel frattempo» dice cosa accadeva altrove nel mondo.', en: '“Meanwhile” (Nel frattempo) tells what was happening elsewhere.' },
  { id: 'collapse', it: 'Riduci lo riporta alla larghezza di prima.', en: 'Collapse (Riduci) brings it back.' },
  { id: 'journeys', it: '5 · Percorsi apre i viaggi guidati.', en: '5 · Journeys (Percorsi) opens the guided journeys.' },
  { id: 'step', it: 'Ogni tappa porta mappa e data al punto giusto; la freccia passa alla successiva.', en: 'Each step sets the map and the date; the arrow goes to the next one.' },
  { id: 'search', it: '6 · Cerca un luogo, un evento, una persona o una data.', en: '6 · Search for a place, an event, a person or a date.' },
  { id: 'layers', it: 'Livelli accende e spegne ciò che la mappa mostra.', en: 'Layers (Livelli) turns what the map shows on and off.' },
  { id: 'dress', it: '«Come si vestiva»: abiti dei musei per luogo ed epoca.', en: '“How people dressed” (Come si vestiva): museum clothing for the place and time.' },
  { id: 'end', it: 'Tutto viene da fonti reali con licenza. Buon viaggio nel tempo.', en: 'Everything comes from real, licensed sources. Enjoy the journey.' },
];

function arg(name, fallback = undefined) {
  const i = process.argv.indexOf(name);
  return i < 0 ? fallback : process.argv[i + 1];
}
const flag = (name) => process.argv.includes(name);

// --- Captions -----------------------------------------------------------------------------------

/** `75.5` → `00:01:15.500`. */
export function vttTime(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}

/**
 * A WebVTT file for `lang` from the marks (seconds since the start of the trimmed video). Each cue ends 0.2 s before the
 * next one starts, and the last one at `end`. A mark the run did not reach is an error, not a missing caption.
 */
export function buildVtt(lang, marks, end) {
  const times = CUES.map((c) => {
    const at = marks[c.id];
    if (typeof at !== 'number') throw new Error(`no mark for the cue "${c.id}"`);
    return at;
  });
  const lines = ['WEBVTT', ''];
  CUES.forEach((c, i) => {
    const from = times[i];
    const to = i + 1 < times.length ? Math.max(from + 0.5, times[i + 1] - 0.2) : end;
    if (i > 0 && from < times[i - 1]) throw new Error(`the cue "${c.id}" starts before the one above it`);
    lines.push(String(i + 1), `${vttTime(from)} --> ${vttTime(to)}`, c[lang], '');
  });
  return lines.join('\n');
}

// --- The cursor highlight -----------------------------------------------------------------------

/**
 * A ring that follows the pointer and shrinks while a button is down. It is a manual popover, so it sits in the top layer;
 * when a modal dialog opens above it, the next move shows it again on top.
 */
const CURSOR_SCRIPT = `(() => {
  if (window.__guideCursor) return;
  window.__guideCursor = true;
  const start = () => {
    const ring = document.createElement('div');
    ring.setAttribute('popover', 'manual');
    ring.setAttribute('aria-hidden', 'true');
    Object.assign(ring.style, {
      position: 'fixed', inset: 'auto', left: '0', top: '0', width: '30px', height: '30px', margin: '0', padding: '0',
      border: '3px solid rgba(180, 71, 47, 0.95)', borderRadius: '50%', background: 'rgba(180, 71, 47, 0.22)',
      boxShadow: '0 0 0 3px rgba(255, 255, 255, 0.8), 0 2px 8px rgba(0, 0, 0, 0.35)', pointerEvents: 'none',
      translate: '-100px -100px', transition: 'scale 120ms ease-out', overflow: 'visible',
    });
    document.body.appendChild(ring);
    const raise = () => { try { ring.hidePopover(); } catch {} try { ring.showPopover(); } catch {} };
    raise();
    let top = null;
    window.addEventListener('pointermove', (e) => {
      ring.style.translate = (e.clientX - 18) + 'px ' + (e.clientY - 18) + 'px';
      const dialogs = document.querySelectorAll('dialog[open]');
      const last = dialogs[dialogs.length - 1] ?? null;
      if (last !== top) { top = last; raise(); }
    }, true);
    window.addEventListener('pointerdown', () => { ring.style.scale = '0.7'; }, true);
    window.addEventListener('pointerup', () => { ring.style.scale = '1'; }, true);
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();`;

// --- Human-paced input ----------------------------------------------------------------------------

function pacer(page) {
  let at = { x: SIZE.width / 2, y: SIZE.height / 2 };
  const wait = (ms) => page.waitForTimeout(ms);
  const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
  /** Eased by the clock, not by a step count: a busy page that answers each move slowly does not stretch the move. */
  async function glide(x, y, ms) {
    const from = at;
    const t0 = Date.now();
    for (;;) {
      const k = Math.min(1, (Date.now() - t0) / ms);
      const e = ease(k);
      await page.mouse.move(from.x + (x - from.x) * e, from.y + (y - from.y) * e);
      if (k >= 1) break;
      await wait(12);
    }
    at = { x, y };
  }
  async function centre(locator) {
    await locator.waitFor({ state: 'visible', timeout: 30_000 });
    const b = await locator.boundingBox();
    if (!b) throw new Error(`no box for ${locator}`);
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b };
  }
  return {
    wait,
    glide,
    centre,
    /** Moves there at a reading pace (about 700 ms for half the screen). */
    async moveTo(x, y) {
      const d = Math.hypot(x - at.x, y - at.y);
      await glide(x, y, Math.min(1100, Math.max(350, d * 1.1)));
    },
    async click(x, y) {
      await this.moveTo(x, y);
      await wait(180);
      await page.mouse.down();
      await wait(90);
      await page.mouse.up();
      await wait(250);
    },
    async clickOn(locator) {
      const c = await centre(locator);
      await this.click(c.x, c.y);
    },
    async hover(locator) {
      const c = await centre(locator);
      await this.moveTo(c.x, c.y);
    },
    async drag(x1, y1, x2, y2, ms) {
      await this.moveTo(x1, y1);
      await wait(200);
      await page.mouse.down();
      await glide(x2, y2, ms);
      await wait(120);
      await page.mouse.up();
      await wait(200);
    },
    async wheel(x, y, dy, times, every = 140) {
      await this.moveTo(x, y);
      for (let i = 0; i < times; i++) {
        await page.mouse.wheel(0, dy);
        await wait(every);
      }
    },
  };
}

// --- The scenario -------------------------------------------------------------------------------

async function settle(page, ms = 600) {
  // At most 4 s: the warm-up run filled the cache, and a video must not stall on a slow tile.
  await page.waitForFunction(() => {
    const map = window.__map;
    return !map || (map.loaded() && !map.isMoving());
  }, undefined, { timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(ms);
}

/**
 * The events drawn on screen that have a photo and sources, nearest the point first. It reads the detail shards the panel
 * would read (`details/<first byte of sha256(id)>.json`), so it only picks what the panel will show.
 */
async function eventsWithPhoto(page, near, avoid) {
  return page.evaluate(async ({ near, avoid }) => {
    const map = window.__map;
    const markers = (window.__events?.markers ?? []).filter((m) => !m.hidden);
    const rect = map.getCanvas().getBoundingClientRect();
    const onScreen = markers
      .map((m) => ({ m, p: map.project([m.lon, m.lat]) }))
      .map(({ m, p }) => ({ id: m.id, x: rect.left + p.x, y: rect.top + p.y }))
      .filter((e) => e.x > rect.left + 60 && e.x < Math.min(rect.right, avoid) - 60 && e.y > rect.top + 140 && e.y < rect.bottom - 80);
    const shards = new Map();
    const out = [];
    for (const e of onScreen) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(e.id)));
      const key = digest[0].toString(16).padStart(2, '0');
      if (!shards.has(key)) shards.set(key, fetch(`/data/details/${key}.json`).then((r) => r.json()));
      const rec = (await shards.get(key)).records.find((r) => r.id === e.id)?.record;
      if (rec?.photo && (rec.sources?.length ?? 0) > 0) out.push({ ...e, title: rec.title?.it ?? rec.title?.en ?? e.id });
    }
    return out.sort((a, b) => Math.hypot(a.x - near.x, a.y - near.y) - Math.hypot(b.x - near.x, b.y - near.y));
  }, { near, avoid });
}

async function scenario(page, base, lang, mark) {
  const p = pacer(page);
  const tid = (id) => page.getByTestId(id);
  await page.goto(`${base}/#t=1500&c=14,32&z=1.7&lang=${lang}`);
  await tid('map-controls').waitFor({ state: 'visible', timeout: 90_000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(() => {
    // The hint belongs to a first visit, not to the guide itself.
    try { localStorage.setItem('diorama.guide.hint', 'dismissed'); } catch {}
    document.querySelector('[data-testid="guide-hint-dismiss"]')?.click();
  });
  await settle(page, 1500);
  await page.mouse.move(SIZE.width / 2, SIZE.height / 2);

  // Intro.
  mark('start');
  mark('intro');
  await p.moveTo(720, 380);
  await p.wait(2200);

  // 1. The timeline: drag, zoom, Play.
  const axis = await p.centre(tid('timeline-axis'));
  mark('drag');
  await p.drag(axis.x, axis.y, axis.x - 260, axis.y, 2200);
  await p.wait(300);
  await p.drag(axis.x - 40, axis.y, axis.x + 180, axis.y, 1600);
  await p.wait(500);
  mark('zoom-time');
  await p.wheel(axis.x + 120, axis.y, -200, 5, 220);
  await p.wait(800);
  await p.wheel(axis.x + 120, axis.y, 200, 5, 220);
  await p.wait(500);
  mark('play');
  await p.clickOn(tid('timeline-play'));
  await p.wait(3800);
  await p.clickOn(tid('timeline-play'));
  await settle(page, 300);

  // 2. The map: zoom, pan, borders through time.
  const europe = await page.evaluate(() => {
    const r = window.__map.getCanvas().getBoundingClientRect();
    const q = window.__map.project([12, 47]);
    return { x: r.left + q.x, y: r.top + q.y };
  });
  mark('zoom-map');
  await p.wheel(europe.x, europe.y, -240, 5, 220);
  await settle(page, 500);
  mark('pan');
  await p.drag(760, 420, 600, 470, 1500);
  await settle(page, 400);
  mark('borders');
  const axis2 = await p.centre(tid('timeline-axis'));
  await p.drag(axis2.x, axis2.y, axis2.x + 300, axis2.y, 3200);
  await settle(page, 400);
  await p.drag(axis2.x + 300, axis2.y, axis2.x + 120, axis2.y, 1600);
  await settle(page, 300);
  // A drag lands on a slightly different year each run; typing the year makes scene 3 the same every time.
  await p.clickOn(tid('timeline-date'));
  await tid('timeline-date-input').waitFor({ state: 'visible' });
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('1580', { delay: 120 });
  await page.keyboard.press('Enter');
  await settle(page, 900);

  // 3. An event: the panel, its photo and sources.
  const canvas = await page.evaluate(() => window.__map.getCanvas().getBoundingClientRect().toJSON());
  // The markers of the new date may still be on their way (always in the warm-up run): look again for up to 20 s.
  let candidates = [];
  for (let tries = 0; tries < 40 && candidates.length === 0; tries++) {
    if (tries > 0) await p.wait(500);
    candidates = await eventsWithPhoto(page, { x: canvas.left + canvas.width / 2, y: canvas.top + canvas.height / 2 }, SIZE.width - 520);
  }
  if (candidates.length === 0) {
    const state = await page.evaluate(() => ({
      date: document.querySelector('[data-testid="timeline-date"]')?.textContent,
      zoom: window.__map.getZoom(),
      center: window.__map.getCenter(),
      markers: (window.__events?.markers ?? []).length,
    }));
    await page.screenshot({ path: join(root, 'guide-out', 'scene3-failed.png') });
    throw new Error(`no event with a photo and sources on screen for scene 3: ${JSON.stringify(state)}`);
  }
  const pick = candidates[0];
  console.log(`scene 3: ${pick.id} ${pick.title}`);
  mark('event');
  await p.moveTo(pick.x - 80, pick.y - 50);
  await p.wait(300);
  await p.click(pick.x, pick.y);
  await tid('event').waitFor({ state: 'visible', timeout: 30_000 });
  await settle(page, 300);
  mark('panel');
  await p.hover(tid('event-sources'));
  await p.wait(1500);
  await tid('event-photo').waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {});
  await p.hover(tid('event-photo').or(tid('event-title')).first());
  await p.wait(1800);

  // 4. The panel: Expand, Meanwhile, Collapse.
  mark('expand');
  await p.clickOn(tid('panel-expand'));
  await p.wait(1300);
  mark('meanwhile');
  const meanwhile = page.locator('#list-meanwhile-heading, [data-testid="panel-context"] h2').first();
  await p.hover(meanwhile);
  await p.wait(500);
  const context = await p.centre(tid('panel-context'));
  for (let i = 0; i < 4; i++) {
    await p.wheel(context.x, context.y + 80, 160, 1);
    await p.wait(300);
  }
  await p.wait(700);
  mark('collapse');
  await p.clickOn(tid('panel-expand'));
  await p.wait(900);
  // A journey selects its own events: the event above is cleared first.
  const clear = tid('event-clear');
  if (await clear.isVisible()) {
    await clear.scrollIntoViewIfNeeded();
    await p.clickOn(clear);
  }

  // 5. A guided journey, two steps.
  mark('journeys');
  await p.clickOn(tid('journeys-open'));
  const row = page.locator('[data-testid^="journey-open-"]').first();
  await row.waitFor({ state: 'visible', timeout: 30_000 });
  await p.wait(600);
  await p.clickOn(row);
  await tid('journey').waitFor({ state: 'visible', timeout: 30_000 });
  await settle(page, 1800);
  mark('step');
  await p.hover(tid('journey-caption'));
  await p.wait(900);
  await p.clickOn(tid('journey-next'));
  await settle(page, 2400);
  await p.clickOn(tid('journey-leave'));
  await settle(page, 400);

  // 6. Search, Layers, "How they dressed".
  mark('search');
  await p.clickOn(tid('search-input'));
  await page.keyboard.type('Firenze', { delay: 120 });
  const option = page.getByRole('option').first();
  await option.waitFor({ state: 'visible', timeout: 30_000 });
  await p.wait(600);
  await p.clickOn(option);
  await settle(page, 1600);
  mark('layers');
  await p.clickOn(tid('layers-open'));
  await p.wait(500);
  const roads = tid('layer-roads');
  await p.clickOn(roads);
  await settle(page, 1200);
  await p.clickOn(roads);
  await p.wait(300);
  await p.clickOn(tid('layers-open'));
  await p.wait(300);
  mark('dress');
  if (!(await tid('panel').evaluate((e) => e.classList.contains('open')))) await p.clickOn(tid('panel-toggle'));
  const dress = tid('panel-dress');
  await dress.waitFor({ state: 'attached', timeout: 30_000 });
  await dress.scrollIntoViewIfNeeded();
  await p.wait(400);
  await p.hover(dress);
  await p.wait(600);
  const item = tid('dress-open').first();
  await p.clickOn(item);
  await tid('dress-lightbox').waitFor({ state: 'visible', timeout: 30_000 });
  await p.wait(1800);
  await p.clickOn(tid('dress-close'));
  await p.wait(500);
  mark('end');
  await p.moveTo(720, 420);
  await p.wait(3000);
  mark('stop');
}

// --- Encoding -----------------------------------------------------------------------------------

function playwrightFfmpeg() {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '';
  const cache = process.env.LOCALAPPDATA ?? (process.platform === 'darwin' ? join(home, 'Library', 'Caches') : join(home, '.cache'));
  const dir = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(cache, 'ms-playwright');
  const found = existsSync(dir) ? readdirSync(dir).filter((d) => d.startsWith('ffmpeg-')).sort().at(-1) : undefined;
  const exe = found && readdirSync(join(dir, found)).find((f) => f.startsWith('ffmpeg'));
  if (!exe) throw new Error(`no Playwright ffmpeg under ${dir}: run "npx playwright install ffmpeg"`);
  return join(dir, found, exe);
}

/** An `ffmpeg` on the PATH that can write H.264, or null. Nothing is installed. */
function systemX264() {
  const probe = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  return probe.status === 0 && /libx264/.test(probe.stdout) ? 'ffmpeg' : null;
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}\n${r.stderr}`);
  return r;
}

function encode(out, scenes) {
  const ff = playwrightFfmpeg();
  const raw = join(out, 'raw.webm');
  const { marks: abs } = scenes;
  const trim = Math.max(0, abs.start - 0.3);
  const duration = abs.stop - trim;
  const marks = Object.fromEntries(Object.entries(abs).map(([k, v]) => [k, Math.round((v - trim) * 1000) / 1000]));
  const video = join(out, 'guide.webm');
  console.log(`encode: ${duration.toFixed(1)} s from ${trim.toFixed(2)} s of the raw recording, VP9 ${VIDEO_KBPS} kbit/s`);
  const vp9 = ['-c:v', 'libvpx-vp9', '-b:v', `${VIDEO_KBPS}k`, '-minrate', `${Math.round(VIDEO_KBPS * 0.5)}k`, '-maxrate', `${Math.round(VIDEO_KBPS * 1.45)}k`, '-deadline', 'good', '-cpu-used', '2', '-row-mt', '1', '-tile-columns', '2', '-g', '125', '-an'];
  const passlog = join(out, 'vp9pass');
  run(ff, ['-y', '-loglevel', 'error', '-i', raw, '-ss', String(trim), '-t', String(duration), ...vp9, '-pass', '1', '-passlogfile', passlog, '-f', 'webm', join(out, 'pass1.webm')]);
  run(ff, ['-y', '-loglevel', 'error', '-i', raw, '-ss', String(trim), '-t', String(duration), ...vp9, '-pass', '2', '-passlogfile', passlog, video]);
  for (const f of readdirSync(out)) if (f.startsWith('vp9pass') || f === 'pass1.webm') rmSync(join(out, f));
  // The encoded file can end a little before the last mark (the recorder stops with the page): its own length is the truth.
  const probed = /Duration: (\d+):(\d+):([\d.]+)/.exec(spawnSync(ff, ['-hide_banner', '-i', video], { encoding: 'utf8' }).stderr);
  const length = probed ? Number(probed[1]) * 3600 + Number(probed[2]) * 60 + Number(probed[3]) : duration;

  writeFileSync(join(out, 'guide.it.vtt'), buildVtt('it', marks, length));
  writeFileSync(join(out, 'guide.en.vtt'), buildVtt('en', marks, length));

  const frames = join(out, 'frames');
  rmSync(frames, { recursive: true, force: true });
  mkdirSync(frames);
  run(ff, ['-y', '-loglevel', 'error', '-i', video, '-ss', String(marks[POSTER_AT] + 1.2), '-frames:v', '1', '-c:v', 'png', join(out, 'poster.png')]);
  run(ff, ['-y', '-loglevel', 'error', '-i', video, '-ss', String(marks[PREVIEW.from]), '-t', String(PREVIEW.seconds), '-vf', `scale=${PREVIEW.width}:-2`, '-r', String(PREVIEW.fps), '-c:v', 'png', join(frames, '%03d.png')]);
  const media = join(root, 'docs', 'media');
  mkdirSync(media, { recursive: true });
  const py = process.env.DIORAMA_PYTHON || join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  if (!existsSync(py)) throw new Error(`no Python at ${py}: set DIORAMA_PYTHON or create the venv (TESTING.md, "Python"); Pillow comes from pipeline/requirements.txt`);
  run(py, [join(root, 'scripts', 'guide-images.py'), join(out, 'poster.png'), frames, out, media, String(Math.round(1000 / PREVIEW.fps))]);
  rmSync(frames, { recursive: true, force: true });
  rmSync(join(out, 'poster.png'));

  const x264 = systemX264();
  if (x264) {
    run(x264, ['-y', '-loglevel', 'error', '-i', raw, '-ss', String(trim), '-t', String(duration), '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', join(out, 'guide.mp4')]);
  } else {
    rmSync(join(out, 'guide.mp4'), { force: true });
    console.log('encode: no ffmpeg with libx264 on the PATH, so no guide.mp4 (nothing was installed)');
  }

  writeFileSync(join(out, 'scenes.json'), `${JSON.stringify({ ...scenes, trim, duration: Math.round(length * 1000) / 1000, marks }, null, 2)}\n`);
  for (const f of [...readdirSync(out).filter((f) => f !== 'raw.webm').map((f) => join(out, f)), join(media, 'guide-preview.webp'), join(media, 'guide-poster.webp')]) {
    if (existsSync(f) && statSync(f).isFile()) console.log(`  ${f}: ${statSync(f).size.toLocaleString('en')} B`);
  }
  console.log(`duration: ${length.toFixed(2)} s (GUIDE_SECONDS in app/src/guide/guide.ts)`);
}

// --- Main ---------------------------------------------------------------------------------------

async function record(out, base, lang, headed) {
  const { chromium } = await import('@playwright/test');
  const profile = mkdtempSync(join(tmpdir(), 'diorama-guide-'));
  const rawDir = join(out, 'raw');
  rmSync(rawDir, { recursive: true, force: true });
  const context = await chromium.launchPersistentContext(profile, {
    headless: !headed,
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--hide-scrollbars'],
    viewport: SIZE,
    screen: SIZE,
    deviceScaleFactor: 1,
    locale: lang === 'it' ? 'it-IT' : 'en-GB',
    reducedMotion: 'no-preference',
    recordVideo: { dir: rawDir, size: SIZE },
  });
  try {
    await context.addInitScript(CURSOR_SCRIPT);
    // The warm-up run fills the cache; its video is dropped.
    const warm = context.pages()[0] ?? (await context.newPage());
    console.log('record: warm-up run');
    await scenario(warm, base, lang, () => {});
    await warm.close();
    console.log('record: recorded run');
    const page = await context.newPage();
    const t0 = Date.now();
    const marks = {};
    await scenario(page, base, lang, (id) => {
      marks[id] = (Date.now() - t0) / 1000;
    });
    const video = page.video();
    await page.close();
    await video.saveAs(join(out, 'raw.webm'));
    return { base, lang, size: SIZE, recordedAt: new Date().toISOString(), marks };
  } finally {
    await context.close().catch(() => {});
    rmSync(profile, { recursive: true, force: true });
    rmSync(rawDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const out = resolve(arg('--out', join(root, 'guide-out')));
  mkdirSync(out, { recursive: true });
  const base = arg('--base', 'https://diorama.chscq.info').replace(/\/$/, '');
  const lang = arg('--lang', 'it');
  let scenes;
  if (flag('--encode-only')) {
    scenes = JSON.parse(readFileSync(join(out, 'scenes.raw.json'), 'utf8'));
  } else {
    scenes = await record(out, base, lang, flag('--headed'));
    writeFileSync(join(out, 'scenes.raw.json'), `${JSON.stringify(scenes, null, 2)}\n`);
  }
  encode(out, scenes);
}
