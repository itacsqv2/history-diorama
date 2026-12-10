/**
 * The URL hash as `key=value` segments joined by `&` (design 3.8), for example `#t=1500&s=200&lang=it`.
 * Every part of the view state reads and writes its own keys through these two functions.
 */

/** The text of `key`, or null when the hash has no such key. The first segment wins. */
export function hashValue(hash: string, key: string): string | null {
  for (const part of hash.replace(/^#/, '').split('&')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq) === key) return part.slice(eq + 1);
  }
  return null;
}

const NUMBER = /^-?\d+(\.\d+)?$/;

/** `key` as a plain decimal number, or null when it is missing or not one (`1e3` is not). */
export function numberValue(hash: string, key: string): number | null {
  const raw = hashValue(hash, key);
  return raw !== null && NUMBER.test(raw) ? Number(raw) : null;
}

/**
 * Returns the hash with each key of `values` set, or removed when its value is null. Every other
 * non-empty segment keeps its exact text and position; a repeated key keeps only its first place;
 * a new key is appended. Empty segments (`&&`, a leading or trailing `&`) are dropped.
 */
export function hashWith(hash: string, values: Readonly<Record<string, string | null>>): string {
  const seen = new Set<string>();
  const parts = hash
    .replace(/^#/, '')
    .split('&')
    .filter((p) => p !== '')
    .flatMap((part) => {
      const eq = part.indexOf('=');
      const key = eq < 0 ? part : part.slice(0, eq);
      if (!Object.hasOwn(values, key)) return [part];
      if (seen.has(key)) return [];
      seen.add(key);
      const value = values[key];
      return value === null ? [] : [`${key}=${value}`];
    });
  for (const [key, value] of Object.entries(values)) if (!seen.has(key) && value !== null) parts.push(`${key}=${value}`);
  return `#${parts.join('&')}`;
}
