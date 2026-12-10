/**
 * The display label of a language map (design 3.10, "Data labels"). Event titles, descriptions, and place
 * and person names use it; polity labels do not, because they carry Cliopatria's `n` and `n_it` instead.
 */

/**
 * The languages the pipeline asks Wikidata for, in order: `pipeline/fetch/wikidata.py` `LABEL_LANGUAGES`.
 * `mul` is Wikidata's multilingual label; some items carry their English-script name only there.
 */
export const LABEL_LANGUAGES = ['it', 'en', 'mul', 'fr', 'es', 'de', 'pt', 'ru', 'zh', 'ja', 'ar'] as const;

/** The label to show, and the language it is in. `fallback` is true when that is not the reader's language. */
export type PickedLabel = { text: string; lang: string; fallback: boolean };

/** The fixed chain after `mul`: `fr` … `ar`. `it` is not in it; for a reader of another language it is just a label. */
const CHAIN = LABEL_LANGUAGES.filter((lang) => lang !== 'it' && lang !== 'en' && lang !== 'mul');

/**
 * The reader's language, else `en`, else `mul`, else the first label in the chain (`fr` … `ar`), else any
 * other label, such as the earliest-edition label of an item with none of the above. Returns null only
 * when the map holds no label at all: a caller never shows a raw QID in place of a label that exists.
 *
 * The data the app receives must carry at most one label outside `it`, `en`, `mul` and the chain: the
 * earliest-edition one. Cutting the labels to that set is the publish step's job (#53), not this
 * function's. If more than one such label arrives anyway, the first in code order wins, so the pick is
 * deterministic.
 */
export function pickLabel(labels: Readonly<Record<string, string>> | null | undefined, reader: string): PickedLabel | null {
  if (!labels) return null;
  const has = (lang: string): boolean => Object.hasOwn(labels, lang) && labels[lang] !== '';
  const order = [...new Set([reader, 'en', 'mul', ...CHAIN])];
  let lang = order.find(has);
  lang ??= Object.keys(labels).sort().find(has);
  return lang === undefined ? null : { text: labels[lang], lang, fallback: lang !== reader };
}
