import type en from './en.json';
import type { Lang } from '../state/lang';
import { formatMessage, type MessageVars } from './format';

/**
 * Message catalogues (design 3.10). English defines the key set; the parity test
 * (catalogue.test.ts) fails when Italian has a key English lacks, or the reverse.
 */
export type MessageKey = keyof typeof en;
export type Catalogue = Readonly<Record<MessageKey, string>>;
export type Translate = (key: MessageKey, vars?: MessageVars) => string;

/** Each catalogue is its own chunk: the bundle fetches only the active one. */
const loaders: Record<Lang, () => Promise<{ default: Catalogue }>> = {
  en: () => import('./en.json'),
  it: () => import('./it.json'),
};

export async function loadCatalogue(lang: Lang): Promise<Catalogue> {
  return (await loaders[lang]()).default;
}

export function translator(catalogue: Catalogue, lang: Lang): Translate {
  return (key, vars = {}) => formatMessage(catalogue[key], vars, lang);
}
