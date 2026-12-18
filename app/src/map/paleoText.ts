import { format, PRESENT } from '@diorama/time';
import type { Translate } from '../i18n/catalogue';
import type { Lang } from '../state/lang';
import { displayPrecision } from '../timeline/scale';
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
