// Types for scripts/record-guide.mjs, so its test can import it.
export const CUES: readonly { id: string; it: string; en: string }[];
export function vttTime(seconds: number): string;
export function buildVtt(lang: 'it' | 'en', marks: Record<string, number>, end: number): string;
