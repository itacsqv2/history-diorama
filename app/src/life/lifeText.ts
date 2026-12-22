import type { Translate } from '../i18n/catalogue';
import type { Lang } from '../state/lang';
import { formatAge, type GeoInterval } from '../timeline/geologic';
import { eventName, eventsAround, type Appearance, type Extinction, type Life } from './life';

/** Group names shown before "Show all": the block stays short on a phone. */
export const NAMES_SHOWN = 5;

/** Stand where an event name goes in a sentence, so the panel can set it in its own language and link it. */
export const EVENT_TOKEN = '\u0003';

export interface EdgeLine {
  /** The sentence with `EVENT_TOKEN` where the event's name goes. */
  text: string;
  event: { name: string; fallback: boolean; url?: string };
  /** `ends` at the stage's top edge, `begins` at its base. */
  kind: 'ends' | 'begins';
}

/** The extinction events on the stage's edges, each as a sentence with its date (#247). Order: those that end the stage, then those that start it. */
export function edgeLines(life: Life, stage: GeoInterval, lang: Lang, tr: Translate): EdgeLine[] {
  const { ends, begins } = eventsAround(life, stage);
  const lines: EdgeLine[] = [];
  for (const [kind, list] of [['ends', ends], ['begins', begins]] as const) {
    for (const e of list) {
      lines.push({ kind, text: tr(kind === 'ends' ? 'panel.life.ends' : 'panel.life.begins', { event: EVENT_TOKEN, age: formatAge(e.ageMa, lang) }), event: { ...eventName(e, lang), ...(e.url ? { url: e.url } : {}) } });
    }
  }
  return lines;
}

/** One group of the list: its name and rank. */
export function groupRow(g: Appearance, tr: Translate): { name: string; rank: string } {
  return { name: g.name, rank: tr(g.rank === 'phylum' ? 'panel.life.phylum' : 'panel.life.class') };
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
