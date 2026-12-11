import type { ReactNode, Ref } from 'react';
import { pickLabel } from '@diorama/schema/labels';
import { useI18n } from '../i18n/I18n';

/**
 * The only way the panels render a source string (#57, design 3.10, 3.11): an event title or
 * description, a place, person or polity name from a detail record. The text is data from Wikidata, so
 * it is never HTML. It is one React text node, which React escapes, inside a `span` with `dir="auto"`
 * so a right-to-left fallback lays out on its own (the pipeline strips bidi control characters).
 *
 * A label not in the reader's language carries `lang` on that span (WCAG 3.1.2) and a marker with the
 * language shown ("EN", "ZH", "MUL"). The marker and the hidden note naming the language are in the
 * reader's language, so they sit outside the `lang` span, as in the polity `Name`.
 */

/** A language map as a record carries it: language code to text. */
export type LangMap = Readonly<Record<string, string>>;

export interface SourceTextProps {
  /** A language map: the label in the reader's language, else the fallback chain (`pickLabel`). */
  text?: LangMap | null;
  /**
   * A single string from the data or the URL that is in no particular language, such as a source
   * locator or an ID a link named. Shown as is, with no `lang` and no marker.
   */
  plain?: string;
  /** The element around the text. */
  as?: 'span' | 'p' | 'h3' | 'code';
  testId?: string;
  className?: string;
  tabIndex?: number;
  ref?: Ref<HTMLElement>;
  /**
   * Shown inside the element when the map holds no label at all: a catalogue text such as "untitled",
   * never an ID. Without it the component renders nothing.
   */
  empty?: ReactNode;
}

/** The language's name in the reader's language, or its code when `Intl` does not know it. */
export function languageName(code: string, reader: string): string {
  try {
    return new Intl.DisplayNames([reader], { type: 'language', fallback: 'code' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export function SourceText({ text, plain, as: Tag = 'span', testId, className, tabIndex, ref, empty }: SourceTextProps) {
  const { lang, t } = useI18n();
  const outer = { className, tabIndex, 'data-testid': testId, ref: ref as Ref<never> };
  if (plain !== undefined) {
    return (
      <Tag {...outer}>
        <span dir="auto">{plain}</span>
      </Tag>
    );
  }
  const pick = pickLabel(text, lang);
  if (!pick) return empty === undefined ? null : <Tag {...outer}>{empty}</Tag>;
  if (!pick.fallback) {
    return (
      <Tag {...outer}>
        <span dir="auto" data-testid={testId && `${testId}-text`}>{pick.text}</span>
      </Tag>
    );
  }
  return (
    <Tag {...outer}>
      <span dir="auto" lang={pick.lang} data-testid={testId && `${testId}-text`}>
        {pick.text}
      </span>
      <span className="lang-marker" aria-hidden="true" data-testid={testId && `${testId}-marker`}>
        {pick.lang.toUpperCase()}
      </span>
      <span className="visually-hidden">{t('source.fallback', { language: languageName(pick.lang, lang) })}</span>
    </Tag>
  );
}
