/**
 * Characters never stored in text (design 3.5, step 2): C0 controls except tab and newline, DEL and C1
 * controls, and the bidirectional embedding, override and isolate characters.
 */
// oxlint-disable-next-line no-control-regex -- matching control characters is the point of this pattern.
const FORBIDDEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F‪-‮⁦-⁩]/gu;

/** True when `s` contains a character `normalizeText` would remove. */
export function hasForbiddenChars(s: string): boolean {
  FORBIDDEN.lastIndex = 0;
  const found = FORBIDDEN.test(s);
  FORBIDDEN.lastIndex = 0;
  return found;
}

/**
 * Stored text is raw (AC-25): forbidden characters removed, then Unicode NFC. It is never HTML-escaped,
 * so an apostrophe stays `'`. Removal comes first so a stripped character cannot block composition.
 */
export function normalizeText(s: string): string {
  return s.replace(FORBIDDEN, '').normalize('NFC');
}
