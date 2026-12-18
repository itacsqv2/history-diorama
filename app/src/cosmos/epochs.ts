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
/** A catalogue key of the cosmology texts: the table names its words, and the view finds them in the catalogue. */
const key = (v: unknown): v is MessageKey => typeof v === 'string' && v.startsWith('cosmos.');
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The rows the view lists: the epochs of the early universe, not the present. Null for anything that is not the table. */
export function parseEpochs(raw: unknown): Epochs | null {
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
    if (!isObject(i) || !str(i.id) || !str(i.file) || !str(i.title) || !str(i.credit) || !str(i.license) || !str(i.licenseUrl) || !str(i.sourceUrl) || !key(i.captionKey) || !str(i.rowId) || !num(i.width) || !num(i.height)) return null;
    if (!rows.some((r) => r.id === i.rowId)) continue;
    images.push({ id: i.id, file: i.file, title: i.title, credit: i.credit, license: i.license, licenseUrl: i.licenseUrl, sourceUrl: i.sourceUrl, captionKey: i.captionKey, rowId: i.rowId, width: i.width, height: i.height });
  }
  return { ageOfUniverseYears: raw.ageOfUniverseYears, rows, images };
}

export async function loadEpochs(url: string = EPOCHS_URL, fetchFn: typeof fetch = fetch): Promise<Epochs> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const epochs = parseEpochs(await response.json());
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
  if (years >= 1e9) return `${n(years / 1e9)} ${tr('cosmos.unit.billion')}`;
  if (years >= 1e6) return `${n(years / 1e6)} ${tr('cosmos.unit.million')}`;
  if (years >= 1e3) return `${n(years / 1e3)} ${tr('cosmos.unit.thousand')}`;
  return `${n(Math.max(0, years))} ${tr('cosmos.unit.year')}`;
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
