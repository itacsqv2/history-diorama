import { format, PRESENT } from '@diorama/time';
import type { Translate } from '../i18n/catalogue';
import type { Lang } from '../state/lang';
import { displayPrecision } from '../timeline/scale';
import { ageMaAt, type PaleoIndex, type PaleoLoad, type Slice } from './paleo';

/** The slice ages around the model handover where the reader is told the model changes (#201). */
const HANDOVER_NEAR_MA = 15;
/** Merdith's own README calls its coastline file "mainly for the past 400 Ma". */
const MERDITH_RELIABLE_MA = 400;

function ageText(ageMa: number, lang: Lang, tr: Translate): string {
  return ageMa === 0 ? tr('map.paleo.today') : format(PRESENT - ageMa * 1e6, 1e6, lang);
}

/**
 * What the card under the top bar says about the slice on screen: its age and model, that it is today's
 * coastline moved by the plate model and no ancient shoreline, the reader's own date when it differs, the
 * model handover near 250 Ma, and the model authors' limit for Merdith before 400 Ma (#201, PRD-DTM-02).
 */
export function paleoLines(shown: Slice, index: PaleoIndex, t: number, span: number, lang: Lang, tr: Translate): string[] {
  const model = index.models.get(shown.model);
  const lines = [
    tr('map.paleo.label', { age: ageText(shown.ageMa, lang, tr), model: model?.name ?? shown.model, version: model?.version ?? '' }),
    tr('map.paleo.kind'),
  ];
  if (Math.abs(ageMaAt(t) - shown.ageMa) > 1e-6) lines.push(tr('map.paleo.nearest', { date: format(t, displayPrecision(span), lang) }));
  const pair = [...index.models.values()].sort((a, b) => a.fromMa - b.fromMa).map((m) => m.name);
  if (pair.length === 2 && Math.abs(shown.ageMa - index.handoverMa) <= HANDOVER_NEAR_MA) lines.push(tr('map.paleo.handover', { from: pair[0], to: pair[1], age: ageText(index.handoverMa, lang, tr) }));
  if (shown.model === 'merdith2021' && shown.ageMa > MERDITH_RELIABLE_MA) lines.push(tr('map.paleo.caveat'));
  return lines;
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
