#!/usr/bin/env node
/**
 * Records the video guide (how to move around DIORAMA) from the real app, then writes every file the guide needs.
 *
 *   npm run guide:record -- [--base <url>] [--out <folder>] [--lang it] [--encode-only] [--headed]
 *
 * - **Base.** The live site by default (`https://diorama.chscq.info`), read-only: a local build carries only the test
 *   fixtures, and the guide must show real borders, events, photos and journeys. `--base http://localhost:4173` records a
 *   local build instead. The script only loads pages and clicks; it writes only to `--out` and `docs/media/`.
 * - **Recording.** Chromium on the real GPU (ANGLE on D3D11 on Windows, on Vulkan on Linux), 1440×900, Italian interface,
 *   with a visible cursor highlight and eased, human-paced moves. The scenario runs twice in one persistent profile: the
 *   first run fills the HTTP cache and is thrown away, so the recorded run shows no tile or photo still loading.
 * - **Chapters.** The scenario is a list of chapters (`CHAPTERS`). Each one opens its own view through the address, as a
 *   shared link would, so a chapter does not depend on where the one before it left the map.
 * - **Files** (in `--out`, default `guide-out/`, ignored by git):
 *   `guide.webm` (VP9, no audio), `guide.it.vtt`, `guide.en.vtt` (timed from the scene marks), `poster.webp`,
 *   `scenes.json` (the marks), and `guide.mp4` (H.264) only when an `ffmpeg` with libx264 is on the PATH. It also writes the
 *   README's `docs/media/guide-preview.webp` (a short loop of several scenes) and `docs/media/guide-poster.webp`.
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
/** The real GPU: Direct3D 11 on Windows, Vulkan on Linux, the browser's own choice elsewhere. */
const GPU_ARGS = { win32: ['--use-angle=d3d11'], linux: ['--use-angle=vulkan', '--enable-features=Vulkan'] }[process.platform] ?? [];
const SIZE = { width: 1440, height: 900 };
/** Target size of `guide.webm`: about 24 MB for about four minutes. */
const VIDEO_KBPS = 800;
/** The README loop: clips of the trimmed video, each from a mark plus `after` seconds, `seconds` long. */
const PREVIEW = {
  fps: 8,
  width: 720,
  clips: [
    { from: 'borders', after: 0.8, seconds: 3.5 },
    { from: 'gallery', after: 1.5, seconds: 1.5 },
    { from: 'bands', after: 1, seconds: 2 },
    { from: 'roads', after: 6, seconds: 2 },
    { from: 'trade', after: 4, seconds: 2 },
    { from: 'compare', after: 7, seconds: 2.5 },
    { from: 'fossils', after: 5, seconds: 2 },
  ],
};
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
  { id: 'zoom-map', it: '2 · La mappa. Rotella o pizzico per ingrandire, trascina per spostarti.', en: '2 · The map. Wheel or pinch to zoom in, drag to move around.' },
  { id: 'borders', it: 'I confini cambiano con l’anno. Clicca la data per scriverne uno.', en: 'The borders change with the year. Click the date to type one.' },
  { id: 'polity', it: 'Clicca un territorio: anni, fonte e certezza del confine, eventi collegati.', en: 'Click a territory: its years, its source, how certain the border is, related events.' },
  { id: 'flat', it: 'Globo o Mappa piana: scegli tu la proiezione.', en: 'Globe (Globo) or flat map (Mappa piana): you choose the projection.' },
  { id: 'event', it: '3 · Clicca un evento sulla mappa: data, luogo e fonti.', en: '3 · Click an event on the map: its date, place and sources.' },
  { id: 'gallery', it: 'Le immagini si aprono in grande, con autore e licenza.', en: 'Images open large, with their author and licence.' },
  { id: 'expand', it: '4 · Espandi allarga il pannello «Qui e nel frattempo».', en: '4 · Expand (Espandi) widens the “Here and meanwhile” panel.' },
  { id: 'meanwhile', it: '«Nel frattempo» dice cosa accadeva altrove nel mondo.', en: '“Meanwhile” (Nel frattempo) tells what was happening elsewhere.' },
  { id: 'bands', it: 'Dieci fasce, una per regione: quanti eventi, quali, e come si collegano.', en: 'Ten bands, one per region: how many events, which ones, and how they link.' },
  { id: 'search', it: '5 · Cerca un luogo, un evento, una persona o una data.', en: '5 · Search for a place, an event, a person or a date.' },
  { id: 'person', it: 'Ogni persona ha la sua scheda, con ritratto, eventi e luoghi.', en: 'Each person has a view, with a portrait, events and places.' },
  { id: 'places', it: '6 · Ingrandisci fino alla città: i quadratini sono i luoghi.', en: '6 · Zoom in to a city: the small squares are places.' },
  { id: 'milan', it: 'A Milano, sotto i confini di allora, le strade di oggi.', en: 'In Milan, today’s streets lie under the borders of the time.' },
  { id: 'roads', it: '7 · Livelli accende altri dati: qui le strade romane.', en: '7 · Layers (Livelli) turns on more data: here, the Roman roads.' },
  { id: 'monks', it: 'Movimenti: dalle abbazie madri alle figlie, nel XII secolo.', en: 'Movements (Movimenti): from mother abbeys to daughter houses, in the 12th century.' },
  { id: 'trade', it: 'E i viaggi della Compagnia olandese delle Indie orientali.', en: 'And the voyages of the Dutch East India Company.' },
  { id: 'compare', it: '8 · Confronta: due luoghi affiancati, nello stesso anno.', en: '8 · Compare (Confronta): two places side by side, in the same year.' },
  { id: 'journeys', it: '9 · Percorsi apre i viaggi guidati.', en: '9 · Journeys (Percorsi) opens the guided journeys.' },
  { id: 'step', it: 'Ogni tappa porta mappa e data al punto giusto; la freccia passa alla successiva.', en: 'Each step sets the map and the date; the arrow goes to the next one.' },
  { id: 'dress', it: '10 · «Come si vestiva»: abiti e tessuti dei musei, per luogo ed epoca.', en: '10 · “How people dressed” (Come si vestiva): museum clothing and textiles for the place and time.' },
  { id: 'cosmos', it: '11 · Il tempo profondo: indietro fino al Big Bang.', en: '11 · Deep time: all the way back to the Big Bang.' },
  { id: 'paleo', it: 'I continenti si spostano: 150 milioni di anni fa.', en: 'The continents move: 150 million years ago.' },
  { id: 'fossils', it: 'Con i Fossili accesi: dove sono stati trovati, e i primi fossili noti.', en: 'With Fossils (Fossili) on: where they were found, and the first known fossils.' },
  { id: 'credits', it: 'Crediti elenca ogni fonte e ogni licenza.', en: 'Credits (Crediti) lists every source and every licence.' },
  { id: 'language', it: 'Tutto in italiano e in inglese.', en: 'Everything in Italian and in English.' },
  { id: 'end', it: 'L’indirizzo conserva la vista esatta: copialo per condividerla. Buon viaggio nel tempo.', en: 'The address keeps the exact view: copy it to share it. Enjoy the journey.' },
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

export function pacer(page) {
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
    // `hidden` on a marker counts the events behind it (its halo): the marker itself is always drawn.
    const markers = window.__events?.markers ?? [];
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

/**
 * Clears what a scene leaves behind and the address does not hold: the selection and the search text.
 * `setPanel` resets the panel's scroll when it closes it.
 */
async function tidy(page) {
  await page.evaluate(() => {
    for (const id of ['event-clear', 'polity-clear', 'flow-clear', 'road-clear']) document.querySelector(`[data-testid="${id}"]`)?.click();
    const input = document.querySelector('[data-testid="search-input"]');
    if (input?.value) {
      // React listens to the native setter's `input` event, not to a plain assignment.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
}

/** Covers the page with the sea's colour, or uncovers it. A manual popover, so it also covers an open dialog. */
async function curtain(page, on) {
  await page.evaluate((show) => {
    let sheet = document.getElementById('guide-curtain');
    if (!sheet) {
      sheet = document.createElement('div');
      sheet.id = 'guide-curtain';
      sheet.setAttribute('popover', 'manual');
      sheet.setAttribute('aria-hidden', 'true');
      Object.assign(sheet.style, {
        position: 'fixed', inset: '0', width: '100vw', height: '100vh', maxWidth: 'none', maxHeight: 'none', margin: '0', padding: '0',
        border: '0', background: '#c8d4d6', opacity: '0', transition: 'opacity 220ms ease-in-out', pointerEvents: 'none',
      });
      document.body.appendChild(sheet);
    }
    if (show) sheet.showPopover();
    // Read a layout value first, so the change of opacity is a transition and not a jump.
    void sheet.offsetWidth;
    sheet.style.opacity = show ? '1' : '0';
  }, on);
  await page.waitForTimeout(260);
  if (!on) await page.evaluate(() => document.getElementById('guide-curtain')?.hidePopover());
}

/**
 * Cuts to another view behind a short fade: tidies up, then opens it through the address, as a shared link does. Without the
 * fade the new date shows for a moment over the old borders.
 */
async function view(page, hash, ms = 900) {
  await curtain(page, true);
  await tidy(page);
  await page.evaluate((h) => {
    const lang = /[#&]lang=(\w+)/.exec(window.location.hash)?.[1];
    window.location.hash = lang && !/(^|&)lang=/.test(h) ? `${h}&lang=${lang}` : h;
  }, hash);
  await page.getByTestId('timeline-axis').waitFor({ state: 'visible', timeout: 30_000 });
  await settle(page, 500);
  await curtain(page, false);
  await page.waitForTimeout(ms / 2);
}

/** The screen point of a longitude and latitude on the (left) map. */
function pointAt(page, lon, lat) {
  return page.evaluate(([x, y]) => {
    const r = window.__map.getCanvas().getBoundingClientRect();
    const q = window.__map.project([x, y]);
    return { x: r.left + q.x, y: r.top + q.y };
  }, [lon, lat]);
}

/** Types a date in the date field over the timeline. */
async function typeDate(page, p, text) {
  await p.clickOn(page.getByTestId('timeline-date'));
  await page.getByTestId('timeline-date-input').waitFor({ state: 'visible' });
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text, { delay: 90 });
  await p.wait(200);
  await page.keyboard.press('Enter');
}

/** Scrolls the panel back to its top. It must be open: a closed panel has no scroll to set, and keeps the old one for later. */
function panelToTop(page) {
  return page.getByTestId('panel').evaluate((panel) => {
    for (const e of [panel, ...panel.querySelectorAll('*')]) if (e.scrollTop > 0) e.scrollTop = 0;
  });
}

async function setPanel(page, p, open) {
  const now = await page.getByTestId('panel').evaluate((e) => e.classList.contains('open'));
  if (now === open) return;
  if (!open) await panelToTop(page);
  await p.clickOn(page.getByTestId('panel-toggle'));
}

/** Scrolls a part of the panel into view at a reading pace, not in one jump. */
async function scrollTo(page, p, locator, block = 'start') {
  await locator.waitFor({ state: 'attached', timeout: 30_000 });
  await locator.evaluate((e, b) => e.scrollIntoView({ behavior: 'smooth', block: b }), block);
  await p.wait(900);
}

async function toggleLayer(page, p, id) {
  await p.clickOn(page.getByTestId('layers-open'));
  await p.wait(300);
  await p.clickOn(page.getByTestId(`layer-${id}`));
  await p.wait(400);
  await p.clickOn(page.getByTestId('layers-open'));
}

/**
 * The chapters, in order. `hash` is the view each one opens on. `cue` is its first caption, which starts
 * with the cut to that view. `run` gets the page, the pacer and `mark`, which starts the caption of that ID. A chapter closes the menus, the dialogs and the panel it opened.
 */
export const CHAPTERS = [
  {
    id: 'time',
    cue: 'intro',
    hash: 't=1500&s=200&c=14,32&z=1.7',
    async run(page, p, mark) {
      await p.moveTo(720, 380);
      await p.wait(4000);
      const axis = await p.centre(page.getByTestId('timeline-axis'));
      mark('drag');
      await p.drag(axis.x, axis.y, axis.x - 260, axis.y, 2200);
      await p.wait(200);
      await p.drag(axis.x - 40, axis.y, axis.x + 180, axis.y, 1600);
      await p.wait(400);
      mark('zoom-time');
      await p.wheel(axis.x + 120, axis.y, -200, 5, 220);
      await p.wait(700);
      await p.wheel(axis.x + 120, axis.y, 200, 5, 220);
      await p.wait(400);
      mark('play');
      await p.clickOn(page.getByTestId('timeline-play'));
      await p.wait(3800);
      await p.clickOn(page.getByTestId('timeline-play'));
      await settle(page, 300);
    },
  },
  {
    id: 'map',
    cue: 'zoom-map',
    hash: 't=1500&s=200&c=14,32&z=1.7',
    async run(page, p, mark) {
      const europe = await pointAt(page, 12, 47);
      await p.wheel(europe.x, europe.y, -240, 9, 180);
      await settle(page, 300);
      await p.drag(760, 420, 660, 440, 1300);
      await settle(page, 300);
      mark('borders');
      const axis = await p.centre(page.getByTestId('timeline-axis'));
      await p.drag(axis.x, axis.y, axis.x + 330, axis.y, 3200);
      await settle(page, 300);
      await typeDate(page, p, '1580');
      await settle(page, 800);
      mark('polity');
      const poland = await pointAt(page, 26, 52);
      await p.click(poland.x, poland.y);
      await page.getByTestId('polity').waitFor({ state: 'visible', timeout: 30_000 });
      await p.wait(600);
      await p.hover(page.getByTestId('polity-years'));
      await p.wait(900);
      await p.clickOn(page.getByTestId('polity-events-toggle'));
      await p.wait(1900);
      await p.clickOn(page.getByTestId('polity-events-toggle'));
      await setPanel(page, p, false);
      mark('flat');
      await view(page, 't=1580&s=200&c=20,30&z=1.6', 500);
      await p.clickOn(page.getByTestId('projection-flat'));
      await settle(page, 1700);
      await p.clickOn(page.getByTestId('projection-globe'));
      await settle(page, 700);
    },
  },
  {
    id: 'event',
    cue: 'event',
    hash: 't=1580&s=200&c=12,47&z=4',
    async run(page, p, mark) {
      const canvas = await page.evaluate(() => window.__map.getCanvas().getBoundingClientRect().toJSON());
      // The markers of the new date may still be on their way (always in the warm-up run): look again for up to 20 s.
      let candidates = [];
      for (let tries = 0; tries < 40 && candidates.length === 0; tries++) {
        if (tries > 0) await p.wait(500);
        candidates = await eventsWithPhoto(page, { x: canvas.left + canvas.width / 2, y: canvas.top + canvas.height / 2 }, SIZE.width - 520);
      }
      if (candidates.length === 0) throw new Error('no event with a photo and sources on screen for the chapter "event"');
      const pick = candidates[0];
      console.log(`event: ${pick.id} ${pick.title}`);
      await p.moveTo(pick.x - 80, pick.y - 50);
      await p.wait(200);
      await p.click(pick.x, pick.y);
      await page.getByTestId('event').waitFor({ state: 'visible', timeout: 30_000 });
      await settle(page, 600);
      await p.hover(page.getByTestId('event-sources'));
      await p.wait(1800);
      mark('gallery');
      const photo = page.getByTestId('photo-open').first();
      await scrollTo(page, p, photo, 'center');
      await p.clickOn(photo);
      await page.getByTestId('photo-lightbox').waitFor({ state: 'visible', timeout: 30_000 });
      await p.wait(1000);
      await p.hover(page.getByTestId('photo-lightbox-credit'));
      await p.wait(1600);
      await p.clickOn(page.getByTestId('photo-lightbox-close'));
      await p.wait(300);

      mark('expand');
      await view(page, 't=1580&s=200&c=12,47&z=4', 200);
      await setPanel(page, p, true);
      await p.wait(700);
      await p.clickOn(page.getByTestId('panel-expand'));
      await p.wait(2200);
      mark('meanwhile');
      const elsewhere = page.getByTestId('list-meanwhile');
      await scrollTo(page, p, elsewhere);
      await p.hover(elsewhere.getByTestId('list-row').nth(1));
      await p.wait(2600);
      mark('bands');
      await scrollTo(page, p, page.getByTestId('band-rows'), 'center');
      const pin = page.getByTestId('band-pin').nth(4);
      await p.hover(pin);
      await p.wait(1500);
      await p.hover(page.getByTestId('band-goto').nth(5));
      await p.wait(1500);
      await p.clickOn(page.getByTestId('panel-expand'));
      await setPanel(page, p, false);
    },
  },
  {
    id: 'search',
    cue: 'search',
    hash: 't=1500&s=200&c=11,44&z=4.6',
    async run(page, p, mark) {
      await p.clickOn(page.getByTestId('search-input'));
      await page.keyboard.type('Leonardo da Vinci', { delay: 90 });
      const option = page.getByRole('option').first();
      await option.waitFor({ state: 'visible', timeout: 30_000 });
      await p.wait(900);
      mark('person');
      await p.clickOn(option);
      await page.getByTestId('person-born').waitFor({ state: 'visible', timeout: 30_000 });
      await settle(page, 700);
      await p.hover(page.getByTestId('person-born'));
      await p.wait(700);
      await scrollTo(page, p, page.getByTestId('photo-open').first(), 'center');
      await p.wait(1600);
      await scrollTo(page, p, page.getByTestId('person-events-row').first(), 'center');
      await p.wait(1400);
      await setPanel(page, p, false);
    },
  },
  {
    id: 'city',
    cue: 'places',
    hash: 't=100&s=200&c=12.482,41.893&z=11.6',
    async run(page, p, mark) {
      await p.wait(900);
      const place = await pointAt(page, 12.4764, 41.9061); // Ara Pacis
      await p.click(place.x, place.y);
      await page.getByTestId('place-type').waitFor({ state: 'visible', timeout: 30_000 });
      await p.wait(2400);
      await setPanel(page, p, false);
      mark('milan');
      await view(page, 't=1805&s=200&c=9.19,45.465&z=11', 700);
      await p.wheel(720, 380, -240, 5, 220);
      await settle(page, 1800);
    },
  },
  {
    id: 'layers',
    cue: 'roads',
    hash: 't=120&s=200&c=16,42&z=5.2',
    async run(page, p, mark) {
      await toggleLayer(page, p, 'roads');
      await settle(page, 700);
      await p.wheel(720, 420, -200, 3, 220);
      await settle(page, 1300);
      await toggleLayer(page, p, 'roads');
      mark('monks');
      await view(page, 't=1150&s=200&c=5,47&z=4.6', 300);
      await toggleLayer(page, p, 'flows');
      await settle(page, 1000);
      await p.moveTo(760, 380);
      await p.wait(1600);
      mark('trade');
      await view(page, 't=1720&s=200&c=60,5&z=2&l=flows', 1000);
      await p.click(620, 558);
      await page.getByTestId('flow-panel').waitFor({ state: 'visible', timeout: 30_000 });
      await settle(page, 800);
      await p.hover(page.getByTestId('flow-when'));
      await p.wait(2200);
      await setPanel(page, p, false);
    },
  },
  {
    id: 'compare',
    cue: 'compare',
    hash: 't=1500&s=400&c=12,46&z=4',
    async run(page, p, mark) {
      await p.clickOn(page.getByTestId('compare-toggle'));
      await page.getByTestId('map-canvas-b').waitFor({ state: 'visible', timeout: 30_000 });
      await settle(page, 700);
      await p.wheel(1080, 420, 200, 2, 200);
      await p.drag(1330, 420, 800, 400, 1300);
      await p.drag(1280, 420, 860, 400, 1200);
      await settle(page, 500);
      const axis = await p.centre(page.getByTestId('timeline-axis'));
      await p.drag(axis.x, axis.y, axis.x + 420, axis.y, 2800);
      await settle(page, 900);
      await p.clickOn(page.getByTestId('compare-close'));
      await p.wait(300);
    },
  },
  {
    id: 'journey',
    cue: 'journeys',
    hash: 't=1500&s=200&c=0,35&z=2.4',
    async run(page, p, mark) {
      await p.clickOn(page.getByTestId('journeys-open'));
      const row = page.locator('[data-testid^="journey-open-"]').first();
      await row.waitFor({ state: 'visible', timeout: 30_000 });
      await p.wait(600);
      await p.clickOn(row);
      await page.getByTestId('journey').waitFor({ state: 'visible', timeout: 30_000 });
      await settle(page, 1500);
      mark('step');
      await p.hover(page.getByTestId('journey-caption'));
      await p.wait(700);
      await p.clickOn(page.getByTestId('journey-next'));
      await settle(page, 2100);
      await p.clickOn(page.getByTestId('journey-next'));
      await settle(page, 2100);
      await p.clickOn(page.getByTestId('journey-leave'));
      await settle(page, 200);
      await setPanel(page, p, false);
    },
  },
  {
    id: 'dress',
    cue: 'dress',
    hash: 't=1750&s=200&c=-1,50&z=4.6',
    async run(page, p, mark) {
      await setPanel(page, p, true);
      const dress = page.getByTestId('panel-dress');
      await scrollTo(page, p, dress);
      await p.hover(page.getByTestId('dress-open').nth(0));
      await p.wait(500);
      await p.clickOn(page.getByTestId('dress-open').nth(0));
      await page.getByTestId('dress-lightbox').waitFor({ state: 'visible', timeout: 30_000 });
      await p.wait(1600);
      await p.clickOn(page.getByTestId('dress-next'));
      await p.wait(1600);
      await p.clickOn(page.getByTestId('dress-close'));
      await setPanel(page, p, false);
    },
  },
  {
    id: 'deep',
    cue: 'cosmos',
    hash: 't=1750&s=200&c=10,20&z=1.6',
    async run(page, p, mark) {
      await typeDate(page, p, '13,7 miliardi di anni fa');
      await page.getByTestId('cosmos').waitFor({ state: 'visible', timeout: 30_000 });
      await p.wait(500);
      await p.hover(page.getByTestId('cosmos-epochs'));
      await p.wait(2600);
      mark('paleo');
      await typeDate(page, p, '150 milioni di anni fa');
      await page.getByTestId('map-controls').waitFor({ state: 'visible', timeout: 30_000 });
      await settle(page, 900);
      await p.drag(760, 480, 640, 500, 2200);
      await settle(page, 700);
      mark('fossils');
      await view(page, 't=-66000000&c=0,10&z=1.6&p=flat', 700);
      await toggleLayer(page, p, 'life');
      await settle(page, 700);
      await setPanel(page, p, true);
      await p.wait(700);
      await p.hover(page.getByTestId('life-heading'));
      await p.wait(2600);
      await toggleLayer(page, p, 'life');
      await setPanel(page, p, false);
    },
  },
  {
    id: 'end',
    cue: 'credits',
    hash: 't=2024.99&s=100&c=12,30&z=2&p=globe',
    async run(page, p, mark) {
      await p.clickOn(page.getByTestId('credits-open'));
      await page.getByTestId('credits').waitFor({ state: 'visible', timeout: 30_000 });
      await p.wait(700);
      await p.wheel(720, 560, 180, 8, 200);
      await p.wait(600);
      await page.keyboard.press('Escape');
      await p.wait(300);
      mark('language');
      await p.clickOn(page.getByTestId('lang-en'));
      await p.wait(1700);
      await p.clickOn(page.getByTestId('lang-it'));
      await p.wait(500);
      mark('end');
      await p.moveTo(720, 420);
      await p.wait(5400);
    },
  },
];

/** Loads the page on the first chapter's view, then runs the chapters. `mark` gets `start`, every caption ID, then `stop`. */
export async function scenario(page, base, lang, mark, chapters = CHAPTERS) {
  const p = pacer(page);
  // The hint belongs to a first visit, not to the guide itself.
  await page.addInitScript(() => {
    try { localStorage.setItem('diorama.guide.hint', 'dismissed'); } catch {}
  });
  await page.goto(`${base}/#${chapters[0].hash}&lang=${lang}`);
  await page.getByTestId('map-controls').waitFor({ state: 'visible', timeout: 90_000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page, 1500);
  await page.mouse.move(SIZE.width / 2, SIZE.height / 2);
  mark('start');
  for (const [i, chapter] of chapters.entries()) {
    // The caption changes with the cut, not after the new view has settled.
    mark(chapter.cue);
    if (i > 0) await view(page, `${chapter.hash}&lang=${lang}`);
    try {
      await chapter.run(page, p, mark);
    } catch (e) {
      throw new Error(`chapter "${chapter.id}": ${e instanceof Error ? e.message : e}`, { cause: e });
    }
  }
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
  PREVIEW.clips.forEach((clip, i) => {
    const name = join(frames, `${String(i).padStart(2, '0')}-%03d.png`);
    run(ff, ['-y', '-loglevel', 'error', '-i', video, '-ss', String(marks[clip.from] + clip.after), '-t', String(clip.seconds), '-vf', `scale=${PREVIEW.width}:-2`, '-r', String(PREVIEW.fps), '-c:v', 'png', name]);
  });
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
    // The full Chromium, not the headless shell, which has no GPU.
    channel: 'chromium',
    args: [...GPU_ARGS, '--enable-gpu', '--ignore-gpu-blocklist', '--hide-scrollbars'],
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
