import { format, PRESENT } from '@diorama/time';
import type { Translate } from '../i18n/catalogue';
import type { Lang } from '../state/lang';
import { displayPrecision } from '../timeline/scale';
import type { FossilSnapshot } from './fossilController';
import { ageMaAt, type PaleoIndex, type PaleoLoad, type Slice } from './paleo';

/**
 * The slice ages where the reader is told the model changes (#201, approved window): from 5 Myr before the
 * handover to 20 Myr after it, 245 to 270 Ma for the handover at 250 Ma.
 */
const HANDOVER_BEFORE_MA = 5;
const HANDOVER_AFTER_MA = 20;
/** Merdith's own README calls its coastline file "mainly for the past 400 Ma". */
const MERDITH_RELIABLE_MA = 400;

function ageText(ageMa: number, lang: Lang, tr: Translate): string {
  return ageMa === 0 ? tr('map.paleo.today') : format(PRESENT - ageMa * 1e6, 1e6, lang);
}

/**
 * What the card under the top bar says about the slice on screen (#201, PRD-DTM-02). `live` is what a screen
 * reader hears when the slice changes: its age and model, that it is today's coastline moved by the plate model
 * and no ancient shoreline, the model handover near 250 Ma, and the model authors' limit for Merdith before
 * 400 Ma. `date` is the reader's own date when it differs from the slice. It changes on every scrub step, so it
 * stays outside the live region; the timeline announces the date itself (#206).
 */
export function paleoLines(shown: Slice, index: PaleoIndex, t: number, span: number, lang: Lang, tr: Translate): { live: string[]; date: string | null } {
  const model = index.models.get(shown.model);
  const lines = [
    tr('map.paleo.label', { age: ageText(shown.ageMa, lang, tr), model: model?.name ?? shown.model, version: model?.version ?? '' }),
    tr('map.paleo.kind'),
  ];
  const pair = [...index.models.values()].sort((a, b) => a.fromMa - b.fromMa).map((m) => m.name);
  const fromHandover = shown.ageMa - index.handoverMa;
  if (pair.length === 2 && fromHandover >= -HANDOVER_BEFORE_MA && fromHandover <= HANDOVER_AFTER_MA) lines.push(tr('map.paleo.handover', { from: pair[0], to: pair[1], age: ageText(index.handoverMa, lang, tr) }));
  if (shown.model === 'merdith2021' && shown.ageMa > MERDITH_RELIABLE_MA) lines.push(tr('map.paleo.caveat'));
  const date = Math.abs(ageMaAt(t) - shown.ageMa) > 1e-6 ? tr('map.paleo.nearest', { date: format(t, displayPrecision(span), lang) }) : null;
  return { live: lines, date };
}

/**
 * The card of the plain sphere beyond 1 Ga (#201 part B). The live text is fixed for the whole range, so a scrub inside
 * it announces nothing; the reader's own date is a separate line outside the live region.
 */
export function deepLines(t: number, span: number, lang: Lang, tr: Translate): { live: string[]; date: string } {
  return { live: [tr('map.deep.label'), tr('map.deep.note')], date: tr('map.deep.date', { date: format(t, displayPrecision(span), lang) }) };
}

/** The load notice: the slice on screen is not the one of the date, or none is. Null when all is loaded. */
export function paleoNotice(load: PaleoLoad, t: number, span: number, lang: Lang, tr: Translate): string | null {
  switch (load.kind) {
    case 'ok':
      return null;
    case 'stale':
      return tr('map.paleo.stale', { shown: ageText(load.shown.ageMa, lang, tr), date: format(t, displayPrecision(span), lang) });
    case 'none':
      return tr('map.paleo.none');
  }
}

/** Stands where the stage name goes in a fossil line, so the card can set the name in its own language span (`lang="en"`). */
export const STAGE_TOKEN = '\u0001';

export interface FossilLine {
  /** The sentence; the stage's name, when `stage` is set, stands where `STAGE_TOKEN` is. */
  text: string;
  stage: string | null;
}

/**
 * What the card says about the fossil cells (#203), in the live region with the slice text. The lines depend on the stage and
 * the slice only, so the region announces on a stage or slice change and not on every step of the scrub. The stage
 * names are the English names of the International Chronostratigraphic Chart, in every language.
 */
export function fossilLines(f: FossilSnapshot, lang: Lang, tr: Translate): FossilLine[] {
  const n = new Intl.NumberFormat(lang);
  const ages = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 });
  if (f.drawn) {
    const { stage, set } = f.drawn;
    return [
      { text: tr('map.life.stage', { stage: STAGE_TOKEN, from: ages.format(stage.bAge), to: ages.format(stage.tAge), n: n.format(set.occurrences), cells: n.format(set.cells.length) }), stage: stage.name },
      { text: tr('map.life.rule'), stage: null },
    ];
  }
  if (f.gap === 'before') return [{ text: tr('map.life.before'), stage: null }];
  if (f.gap === 'empty') return [f.gapStage ? { text: tr('map.life.empty', { stage: STAGE_TOKEN }), stage: f.gapStage.name } : { text: tr('map.life.emptyDate'), stage: null }];
  return [];
}

/** The notice for a fossil file that failed to load. Null otherwise. */
export function fossilNotice(f: FossilSnapshot, tr: Translate): string | null {
  return f.status === 'failed' ? tr('map.life.none') : null;
}
