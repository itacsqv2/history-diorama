/**
 * Placeholder message lookup. Issue #8 replaces it with the en/it catalogues and the language switch.
 * UI text never appears as a literal in JSX (react/jsx-no-literals).
 */
const en = {
  'app.name': 'DIORAMA',
  'app.tagline': 'The world map with a fourth dimension: time.',
  'app.today': 'Today on this axis is the year {year}.',
} as const;

export type MessageKey = keyof typeof en;

export function t(key: MessageKey, vars: Record<string, string> = {}): string {
  return en[key].replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
}
