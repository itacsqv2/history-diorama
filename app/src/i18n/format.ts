import type { Lang } from '../state/lang';

/**
 * A small subset of ICU MessageFormat (design 3.10):
 *
 * - `{name}` inserts a variable. Numbers are written with `Intl.NumberFormat` for the language.
 * - `{name, plural, =0 {...} one {...} other {...}}` picks a branch: an exact `=n` match first,
 *   then the `Intl.PluralRules` category, then `other`. Inside a branch, `#` is the number.
 *
 * Apostrophes are plain text (Italian needs them often); there is no ICU quoting.
 * A missing variable is left as `{name}` so the gap is visible instead of silent.
 */
export type MessageVars = Readonly<Record<string, string | number>>;

const pluralRules = new Map<Lang, Intl.PluralRules>();
const numberFormats = new Map<Lang, Intl.NumberFormat>();

function rulesFor(lang: Lang): Intl.PluralRules {
  let rules = pluralRules.get(lang);
  if (!rules) pluralRules.set(lang, (rules = new Intl.PluralRules(lang)));
  return rules;
}

function numbersFor(lang: Lang): Intl.NumberFormat {
  let numbers = numberFormats.get(lang);
  if (!numbers) numberFormats.set(lang, (numbers = new Intl.NumberFormat(lang)));
  return numbers;
}

function show(value: string | number, lang: Lang): string {
  return typeof value === 'number' ? numbersFor(lang).format(value) : value;
}

/** Index of the `}` that closes the `{` at `open`, or -1. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

/** Parses `=0 {..} one {..} other {..}` into selector → branch text. */
export function pluralBranches(body: string): Map<string, string> | null {
  const branches = new Map<string, string>();
  let i = 0;
  while (i < body.length) {
    const open = body.indexOf('{', i);
    if (open < 0) {
      if (body.slice(i).trim() !== '') return null;
      break;
    }
    const selector = body.slice(i, open).trim();
    const close = closing(body, open);
    if (!/^(=\d+|zero|one|two|few|many|other)$/.test(selector) || close < 0) return null;
    branches.set(selector, body.slice(open + 1, close));
    i = close + 1;
  }
  return branches.has('other') ? branches : null;
}

function plural(name: string, body: string, vars: MessageVars, lang: Lang): string {
  const raw = vars[name];
  const branches = pluralBranches(body);
  if (typeof raw !== 'number' || !branches) return `{${name}}`;
  const branch = branches.get(`=${raw}`) ?? branches.get(rulesFor(lang).select(raw)) ?? branches.get('other')!;
  return render(branch, vars, lang, raw);
}

function render(text: string, vars: MessageVars, lang: Lang, hash: number | null): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '#' && hash !== null) {
      out += show(hash, lang);
      i++;
      continue;
    }
    if (ch !== '{') {
      out += ch;
      i++;
      continue;
    }
    const close = closing(text, i);
    if (close < 0) {
      out += text.slice(i);
      break;
    }
    const inner = text.slice(i + 1, close);
    const comma = inner.indexOf(',');
    if (comma < 0) {
      const name = inner.trim();
      const value = vars[name];
      out += value === undefined ? `{${name}}` : show(value, lang);
    } else {
      const name = inner.slice(0, comma).trim();
      const rest = inner.slice(comma + 1);
      const comma2 = rest.indexOf(',');
      const kind = comma2 < 0 ? '' : rest.slice(0, comma2).trim();
      out += kind === 'plural' ? plural(name, rest.slice(comma2 + 1), vars, lang) : `{${inner}}`;
    }
    i = close + 1;
  }
  return out;
}

export function formatMessage(message: string, vars: MessageVars, lang: Lang): string {
  return render(message, vars, lang, null);
}

/** Variable names a message uses, for the catalogue parity test. */
export function messageVariables(message: string, names = new Set<string>()): Set<string> {
  for (let i = message.indexOf('{'); i >= 0; i = message.indexOf('{', i + 1)) {
    const close = closing(message, i);
    if (close < 0) break;
    const inner = message.slice(i + 1, close);
    const [name, kind, ...rest] = inner.split(',');
    names.add(name.trim());
    if (kind?.trim() === 'plural') {
      for (const branch of pluralBranches(rest.join(','))?.values() ?? []) messageVariables(branch, names);
    }
    i = close;
  }
  return names;
}

/** False when a message has unbalanced braces or a malformed plural. */
export function isWellFormed(message: string): boolean {
  let depth = 0;
  for (const ch of message) {
    if (ch === '{') depth++;
    else if (ch === '}' && --depth < 0) return false;
  }
  if (depth !== 0) return false;
  for (let i = message.indexOf('{'); i >= 0; i = message.indexOf('{', i + 1)) {
    const close = closing(message, i);
    if (close < 0) return false;
    const inner = message.slice(i + 1, close);
    const [name, kind, ...rest] = inner.split(',');
    if (!/^\s*\w+\s*$/.test(name)) return false;
    if (kind !== undefined) {
      if (kind.trim() !== 'plural') return false;
      const branches = pluralBranches(rest.join(','));
      if (!branches || ![...branches.values()].every(isWellFormed)) return false;
    }
    i = close;
  }
  return true;
}
