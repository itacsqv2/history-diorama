import type { Translate } from '../i18n/catalogue';
import type { Lang } from '../state/lang';
import { formatAge, type GeoInterval } from '../timeline/geologic';
import { eventName, eventsAround, firstsIn, type Appearance, type Extinction, type Life } from './life';

/** Group names shown in the card's sentence; the rest wait behind "and n more" and the list. */
export const NAMES_SHOWN = 8;

/** Stand where a stage name, the group names and an event name go in a sentence, so the card can set each in its own language span. */
export const STAGE_TOKEN = '\u0001';
export const NAMES_TOKEN = '\u0002';
export const EVENT_TOKEN = '\u0003';

export interface LifeLine {
  /** The sentence with the tokens above where a name goes. */
  text: string;
  stage?: string;
  names?: string;
  event?: { name: string; fallback: boolean; url?: string };
  /** `first` for the groups, `rule` for the caveat, `ends` and `begins` for the events at the stage's edges. */
  kind: 'first' | 'rule' | 'ends' | 'begins';
}

/**
 * What the card says about the first known fossils of the stage under the date (#247): the groups, the caveat that
 * these are the oldest fossils the Paleobiology Database holds and no date of origin, and the extinction events on
 * the stage's edges. Empty when no group has its first fossil in the stage. The text depends on the stage only, so the
 * live region announces on a stage change and not on every step of a scrub.
 */
export function lifeLines(life: Life, stage: GeoInterval, lang: Lang, tr: Translate): LifeLine[] {
  const groups = firstsIn(life, stage);
  const shown = groups.slice(0, NAMES_SHOWN).map((g) => g.name).join(', ');
  const more = groups.length > NAMES_SHOWN ? tr('map.life.first.more', { n: groups.length - NAMES_SHOWN }) : '';
  const lines: LifeLine[] = [];
  if (groups.length === 0) {
    lines.push({ kind: 'first', text: tr('map.life.first.empty', { stage: STAGE_TOKEN }), stage: stage.name });
  } else {
    lines.push(
      {
        kind: 'first',
        text: tr('map.life.first.stage', { stage: STAGE_TOKEN, from: formatAge(stage.bAge, lang), to: formatAge(stage.tAge, lang), n: groups.length, names: NAMES_TOKEN, more }),
        stage: stage.name,
        names: shown,
      },
      { kind: 'rule', text: tr('map.life.first.rule') },
    );
  }
  const { ends, begins } = eventsAround(life, stage);
  for (const [kind, list] of [['ends', ends], ['begins', begins]] as const) {
    for (const e of list) {
      lines.push({ kind, text: tr(kind === 'ends' ? 'map.life.first.ends' : 'map.life.first.begins', { event: EVENT_TOKEN, age: formatAge(e.ageMa, lang) }), event: { ...eventName(e, lang), ...(e.url ? { url: e.url } : {}) } });
    }
  }
  return lines;
}

/** One entry of the full list: the group, its rank and the range of its first known fossil. */
export function groupLine(g: Appearance, lang: Lang, tr: Translate): { name: string; rest: string } {
  return { name: g.name, rest: ', ' + tr('map.life.first.item', { rank: tr(g.rank === 'phylum' ? 'map.life.first.phylum' : 'map.life.first.class'), from: formatAge(g.firstMaxMa, lang), to: formatAge(g.firstMinMa, lang) }) };
}

/** The tick's accessible name: one event, or the events a cluster stands for. */
export function tickLabel(events: readonly Extinction[], lang: Lang, tr: Translate): string {
  if (events.length === 1) {
    const e = events[0]!;
    return tr('timeline.lifeEvent', { name: eventName(e, lang).name, age: formatAge(e.ageMa, lang) });
  }
  const ages = events.map((e) => e.ageMa);
  return tr('timeline.lifeCluster', { n: events.length, from: formatAge(Math.max(...ages), lang), to: formatAge(Math.min(...ages), lang) });
}
