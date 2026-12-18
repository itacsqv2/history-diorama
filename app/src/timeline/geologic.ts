import { PRESENT, type Year } from '@diorama/time';
import type { Lang } from '../state/lang';
import { clampView, ERA_BANDS, MIN_BAND_PX } from './scale';

/**
 * The geologic time scale bar (design 2 and 3.4, issue #199). It reads `geologic-scale.json`, which the pipeline
 * builds from Macrostrat's intervals (CC BY 4.0) and the ICS chart's Hadean (`pipeline/geologic.py`), and draws the
 * intervals in the timeline's window with Macrostrat's colours. Without the file the bar stays away.
 */
export const GEOLOGIC_URL = '/data/geologic-scale.json';

export type Rank = 'eon' | 'era' | 'period' | 'epoch' | 'age';
/** Coarse to fine. */
export const RANKS: readonly Rank[] = ['eon', 'era', 'period', 'epoch', 'age'];

/** One interval as published: ages in Ma before the present. */
export interface GeoInterval {
  id: string;
  name: string;
  rank: Rank;
  bAge: number;
  tAge: number;
  color: string;
}

/** The ICS Hadean starts at 4567 Ma. The bar draws it from where the Cosmos range ends, so no date is in two ranges. */
export const HADEAN_ID = 'gts:eon:hadean';

const HEX = /^#[0-9A-Fa-f]{6}$/;
const isRank = (v: unknown): v is Rank => typeof v === 'string' && (RANKS as readonly string[]).includes(v);

/** The intervals if `data` is a `GeologicScale` document of valid, uniquely identified intervals, else null. */
export function parseGeologic(data: unknown): readonly GeoInterval[] | null {
  if (typeof data !== 'object' || data === null) return null;
  const doc = data as { schemaVersion?: unknown; kind?: unknown; unit?: unknown; intervals?: unknown };
  if (doc.schemaVersion !== 1 || doc.kind !== 'GeologicScale' || doc.unit !== 'Ma' || !Array.isArray(doc.intervals)) return null;
  const out: GeoInterval[] = [];
  const seen = new Set<string>();
  for (const r of doc.intervals as unknown[]) {
    if (typeof r !== 'object' || r === null) return null;
    const { id, name, rank, bAge, tAge, color } = r as Record<string, unknown>;
    if (typeof id !== 'string' || seen.has(id) || typeof name !== 'string' || name === '' || !isRank(rank)) return null;
    if (typeof bAge !== 'number' || typeof tAge !== 'number' || !Number.isFinite(bAge) || !Number.isFinite(tAge)) return null;
    if (!(bAge > tAge && tAge >= 0) || typeof color !== 'string' || !HEX.test(color)) return null;
    seen.add(id);
    out.push({ id, name, rank, bAge, tAge, color });
  }
  return out.length > 0 ? out : null;
}

/** Loads the scale. It never rejects: any failure gives no intervals, so no bar, and a console warning. */
export async function loadGeologic(url: string = GEOLOGIC_URL, fetchFn: typeof fetch = fetch): Promise<readonly GeoInterval[]> {
  try {
    const response = await fetchFn(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const intervals = parseGeologic(await response.json());
    if (!intervals) throw new Error('not a GeologicScale of valid intervals');
    return intervals;
  } catch (error) {
    console.warn(`DIORAMA: geologic time scale unavailable (${url}); the timeline shows no time scale bar.`, error);
    return [];
  }
}

let shared: Promise<readonly GeoInterval[]> | null = null;

/** `loadGeologic` once per page. */
export function geologicOnce(): Promise<readonly GeoInterval[]> {
  return (shared ??= loadGeologic());
}

/** Where the bar's intervals live: from the end of the Cosmos range to the start of History (`ERA_BANDS`). */
export const GEOLOGIC_START: Year = ERA_BANDS.cosmos.end;
export const GEOLOGIC_END: Year = ERA_BANDS.history.start;

/** The interval's years, clamped to the bar's range; null when nothing of it is inside. `clamped` marks a moved start. */
export function intervalSpan(i: GeoInterval): { start: Year; end: Year; clamped: boolean } | null {
  const rawStart = PRESENT - i.bAge * 1e6;
  const start = Math.max(rawStart, GEOLOGIC_START);
  const end = Math.min(PRESENT - i.tAge * 1e6, GEOLOGIC_END);
  return start < end ? { start, end, clamped: start !== rawStart } : null;
}

/** The most intervals a window shows: the bar is a row of tab stops, so it never gets longer than this. */
export const MAX_BANDS = 12;

/** Whether the bar shows at all: the window overlaps the range it draws. */
export function barVisible(start: Year, end: Year): boolean {
  return start < GEOLOGIC_END && end > GEOLOGIC_START;
}

/** The finest rank with at most `MAX_BANDS` intervals in the window `[start, end]`; the eons when none is. */
export function pickRank(intervals: readonly GeoInterval[], start: Year, end: Year): Rank {
  for (const rank of [...RANKS].reverse()) {
    const n = intervals.filter((i) => {
      const s = i.rank === rank ? intervalSpan(i) : null;
      return s !== null && s.start < end && s.end > start;
    }).length;
    if (n > 0 && n <= MAX_BANDS) return rank;
  }
  return 'eon';
}

export interface Band {
  interval: GeoInterval;
  left: number;
  right: number;
  /** A band narrower than the minimum target size is drawn but not offered as a control. */
  interactive: boolean;
  /** The ICS start was moved to the Cosmos end. */
  clamped: boolean;
  /** The years the interval covers, for a jump. */
  start: Year;
  end: Year;
}

/** The bands of one rank in the window `[start, end]` drawn `width` px wide, clipped to the bar. */
export function layoutBands(intervals: readonly GeoInterval[], rank: Rank, start: Year, end: Year, width: number): Band[] {
  if (width <= 0 || !(end > start)) return [];
  const out: Band[] = [];
  for (const interval of intervals) {
    if (interval.rank !== rank) continue;
    const s = intervalSpan(interval);
    if (!s || s.start >= end || s.end <= start) continue;
    const band = bandOf(interval, s.start, s.end, s.clamped, start, end, width);
    if (band) out.push(band);
  }
  return out.sort((a, b) => a.left - b.left);
}

/** The band of `interval` over the years `[from, to)` in the window `[start, end]` drawn `width` px wide, or null when empty. */
function bandOf(interval: GeoInterval, from: Year, to: Year, clamped: boolean, start: Year, end: Year, width: number): Band | null {
  const x = (t: Year) => ((t - start) / (end - start)) * width;
  const left = Math.max(0, x(from));
  const right = Math.min(width, x(to));
  if (right - left <= 0) return null;
  return { interval, left, right, interactive: right - left >= MIN_BAND_PX, clamped, start: from, end: to };
}

/** The parts of `[from, to)` that no `covered` range touches, in order. */
function uncovered(from: Year, to: Year, covered: readonly { start: Year; end: Year }[]): { start: Year; end: Year }[] {
  const out: { start: Year; end: Year }[] = [];
  let at = from;
  for (const c of [...covered].sort((a, b) => a.start - b.start)) {
    if (c.end <= at || c.start >= to) continue;
    if (c.start > at) out.push({ start: at, end: c.start });
    at = Math.max(at, c.end);
  }
  if (at < to) out.push({ start: at, end: to });
  return out;
}

/**
 * The bands of the window: those of the finest rank that fits (`pickRank`), plus the part of every coarser interval that
 * no chosen band covers, so a stretch the finer rank does not cover (the Hadean has no era) still shows its eon. On
 * the published scale a coarse interval is covered whole or not at all; the partial case is handled anyway, and
 * `geologic.test.ts` checks it.
 */
export function layoutScale(intervals: readonly GeoInterval[], start: Year, end: Year, width: number): { rank: Rank; bands: Band[] } {
  const rank = pickRank(intervals, start, end);
  const bands = layoutBands(intervals, rank, start, end, width);
  for (const coarser of RANKS.slice(0, RANKS.indexOf(rank)).reverse()) {
    for (const b of layoutBands(intervals, coarser, start, end, width)) {
      for (const gap of uncovered(b.start, b.end, bands)) {
        const part = bandOf(b.interval, gap.start, gap.end, b.clamped && gap.start === b.start, start, end, width);
        if (part) bands.push(part);
      }
    }
  }
  return { rank, bands: bands.sort((a, b) => a.left - b.left) };
}

/** The view a jump to a band opens: its middle, with a window a quarter wider than the band. */
export function bandJump(b: Pick<Band, 'start' | 'end'>): { t: Year; span: number } {
  const t = (b.start + b.end) / 2;
  return clampView(t, (b.end - b.start) * 1.25);
}

const NUMBER = new Map<string, Intl.NumberFormat>();
function number(value: number, lang: Lang): string {
  let f = NUMBER.get(lang);
  if (!f) NUMBER.set(lang, (f = new Intl.NumberFormat(lang, { maximumFractionDigits: 3, useGrouping: false })));
  return f.format(value);
}

/** An age in Ma as "4.567 Ga", "538.8 Ma" or "11.7 ka"; Italian writes the decimal comma. */
export function formatAge(ma: number, lang: Lang): string {
  // Round to the three decimals shown before choosing the unit, so 999.9995 Ma reads "1 Ga", not "1000 Ma".
  const round = (v: number) => Math.round(v * 1e3) / 1e3;
  if (ma > 0 && ma < 1) {
    const ka = round(ma * 1000);
    return ka < 1000 ? `${number(ka, lang)} ka` : `${number(1, lang)} Ma`;
  }
  const r = round(ma);
  return r >= 1000 ? `${number(round(r / 1000), lang)} Ga` : `${number(r, lang)} Ma`;
}

/** Width in px of one glyph of a band name: 9 px uppercase letters with 0.1em of letter spacing. */
export const NAME_CHAR_PX = 7;
const NAME_PAD = 5;

/** Whether a band `width` px wide has room for `name` between its paddings. */
export function nameFits(width: number, name: string): boolean {
  return width >= name.length * NAME_CHAR_PX + 2 * NAME_PAD;
}

/** Whether a jump to `next` changes the view `{ t, span }`: a second click on the same band changes nothing. */
export function jumpChangesView(next: { t: Year; span: number }, view: { t: Year; span: number }): boolean {
  return next.t !== view.t || next.span !== view.span;
}

/** Italian names of the eons, eras and periods of the Phanerozoic; other intervals keep the source's name. */
const NAMES_IT: Readonly<Record<string, string>> = {
  'gts:eon:hadean': 'Adeano',
  'gts:eon:archean': 'Archeano',
  'gts:eon:proterozoic': 'Proterozoico',
  'gts:eon:phanerozoic': 'Fanerozoico',
  'gts:era:eoarchean': 'Eoarcheano',
  'gts:era:paleoarchean': 'Paleoarcheano',
  'gts:era:mesoarchean': 'Mesoarcheano',
  'gts:era:neoarchean': 'Neoarcheano',
  'gts:era:paleoproterozoic': 'Paleoproterozoico',
  'gts:era:mesoproterozoic': 'Mesoproterozoico',
  'gts:era:neoproterozoic': 'Neoproterozoico',
  'gts:era:paleozoic': 'Paleozoico',
  'gts:era:mesozoic': 'Mesozoico',
  'gts:era:cenozoic': 'Cenozoico',
  'gts:period:quaternary': 'Quaternario',
  'gts:period:neogene': 'Neogene',
  'gts:period:paleogene': 'Paleogene',
  'gts:period:cretaceous': 'Cretaceo',
  'gts:period:jurassic': 'Giurassico',
  'gts:period:triassic': 'Triassico',
  'gts:period:permian': 'Permiano',
  'gts:period:carboniferous': 'Carbonifero',
  'gts:period:devonian': 'Devoniano',
  'gts:period:silurian': 'Siluriano',
  'gts:period:ordovician': 'Ordoviciano',
  'gts:period:cambrian': 'Cambriano',
};

export function intervalName(i: Pick<GeoInterval, 'id' | 'name'>, lang: Lang): string {
  return (lang === 'it' && NAMES_IT[i.id]) || i.name;
}

/** The ink for text on a colour: whichever of near-black and white has the higher WCAG contrast. */
export function inkOn(hex: string): '#1a1a1a' | '#ffffff' {
  const [r, g, b] = [1, 3, 5].map((k) => {
    const c = parseInt(hex.slice(k, k + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (lum + 0.05) / 0.0603 >= 1.05 / (lum + 0.05) ? '#1a1a1a' : '#ffffff';
}

