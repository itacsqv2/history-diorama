import { DATA_ROOT } from '../map/eras';
import type { MessageKey, Translate } from '../i18n/catalogue';
import type { Lang } from '../state/lang';

/** `cosmos/epochs.json` (#196, `pipeline/cosmos.py`): the table the cosmological view reads. Years are on the one axis (2000 is the present). */
export const EPOCHS_URL = `${DATA_ROOT}cosmos/epochs.json`;
export const IMAGE_ROOT = `${DATA_ROOT}cosmos/`;

export interface EpochRow {
  id: string;
  labelKey: MessageKey;
  /** The axis year of the epoch. */
  year: number;
  ageAfterBigBangYears: number;
  derived: boolean;
}

export interface EpochImage {
  id: string;
  file: string;
  title: string;
  credit: string;
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  captionKey: MessageKey;
  /** The catalogue key of the picture's alt text: the caption key plus `.alt`. */
  altKey: MessageKey;
  /** The credit text the source asks for, and what DIORAMA changed (keys of `credits.change.*`). */
  attribution: string;
  changes: MessageKey[];
  /** The row at whose date the picture starts to be true to its caption. */
  rowId: string;
  width: number;
  height: number;
}

export interface Epochs {
  ageOfUniverseYears: number;
  rows: EpochRow[];
  images: EpochImage[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The rows the view lists: the epochs of the early universe, not the present. Null for anything that is not the table.
 * `has` says whether the catalogue holds a key: the table names its words, and a key the catalogue lacks makes the table unusable.
 */
export function parseEpochs(raw: unknown, has: (key: string) => boolean): Epochs | null {
  const key = (v: unknown): v is MessageKey => typeof v === 'string' && v.startsWith('cosmos.') && has(v);
  if (!isObject(raw) || raw.schema !== 'cosmos-epochs/1' || !num(raw.ageOfUniverseYears) || !Array.isArray(raw.rows) || !Array.isArray(raw.images)) return null;
  const rows: EpochRow[] = [];
  for (const r of raw.rows) {
    if (!isObject(r) || !str(r.id) || !key(r.labelKey) || !num(r.year) || !num(r.ageAfterBigBangYears) || typeof r.derived !== 'boolean') return null;
    if (r.id === 'cosmos:present') continue;
    rows.push({ id: r.id, labelKey: r.labelKey, year: r.year, ageAfterBigBangYears: r.ageAfterBigBangYears, derived: r.derived });
  }
  rows.sort((a, b) => a.year - b.year);
  if (rows.length === 0) return null;
  const images: EpochImage[] = [];
  for (const i of raw.images) {
    if (!isObject(i) || !str(i.id) || !str(i.file) || !str(i.title) || !str(i.credit) || !str(i.license) || !str(i.licenseUrl) || !str(i.sourceUrl) || !key(i.captionKey) || !has(`${i.captionKey}.alt`) || !str(i.attribution) || !Array.isArray(i.changes) || !i.changes.every((c) => str(c) && has(`credits.change.${c}`)) || !str(i.rowId) || !num(i.width) || !num(i.height)) return null;
    if (!rows.some((r) => r.id === i.rowId)) continue;
    images.push({ id: i.id, file: i.file, title: i.title, credit: i.credit, license: i.license, licenseUrl: i.licenseUrl, sourceUrl: i.sourceUrl, captionKey: i.captionKey, altKey: `${i.captionKey}.alt` as MessageKey, attribution: i.attribution, changes: (i.changes as string[]).map((c) => `credits.change.${c}` as MessageKey), rowId: i.rowId, width: i.width, height: i.height });
  }
  return { ageOfUniverseYears: raw.ageOfUniverseYears, rows, images };
}

export async function loadEpochs(has: (key: string) => boolean, url: string = EPOCHS_URL, fetchFn: typeof fetch = fetch): Promise<Epochs> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const epochs = parseEpochs(await response.json(), has);
  if (!epochs) throw new Error(`${url}: not the cosmology epoch table`);
  return epochs;
}

/** How many rows the date has passed (their year is at or before `t`). The Big Bang row counts from the first instant. */
export function passed(rows: readonly EpochRow[], t: number): number {
  return rows.filter((r) => r.year <= t).length;
}

/** The picture is shown from the date of its row on. Without the table, or without a picture, nothing is shown. */
export function imageAt(epochs: Epochs | null, t: number): EpochImage | null {
  if (!epochs) return null;
  return epochs.images.find((i) => (epochs.rows.find((r) => r.id === i.rowId)?.year ?? Infinity) <= t) ?? null;
}

/** A span of years in words: "9.4 billion years", "371 thousand years", "52 years". Three significant digits at most. */
export function durationText(years: number, lang: Lang, tr: Translate): string {
  const n = (v: number) => new Intl.NumberFormat(lang, { maximumSignificantDigits: 3 }).format(v);
  const rounded = (v: number) => Number(v.toPrecision(3));
  // The unit comes from the rounded value, so 999.6 million years is "1 billion years", not "1,000 million".
  const units = [[1e9, 'cosmos.unit.billion'], [1e6, 'cosmos.unit.million'], [1e3, 'cosmos.unit.thousand']] as const;
  const v = Math.max(0, years);
  for (const [size, key] of units) if (rounded(v / size) >= 1) return `${n(v / size)} ${tr(key)}`;
  return `${n(v)} ${tr('cosmos.unit.year')}`;
}

/** The licence as the reader knows it, from the licence id in the data (`CC-BY-4.0` is "CC BY 4.0"). */
export function licenceLabel(id: string): string {
  return id.replace(/^LicenseRef-/, '').replace(/^(CC)-(BY)-(\d)/, '$1 $2 $3').replace(/^(CC0)-/, '$1 ').replace(/-/g, ' ');
}

/** How old the universe is at the axis year `t`. Never below zero, whatever the date. */
export function ageAt(epochs: Epochs, t: number): number {
  const bigBang = epochs.rows[0]!.year;
  return Math.max(0, t - bigBang);
}

/**
 * The phase of the early universe at `t`, in the table's own words: between two epochs, or after the last one.
 * It changes only when the date crosses an epoch, so it is the live text of the scene.
 */
export function phaseText(rows: readonly EpochRow[], t: number, tr: Translate): string {
  const n = Math.min(Math.max(passed(rows, t), 1), rows.length);
  const from = tr(rows[n - 1]!.labelKey);
  return n === rows.length ? tr('cosmos.phase.after', { from }) : tr('cosmos.phase.between', { from, to: tr(rows[n]!.labelKey) });
}
