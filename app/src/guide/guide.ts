/**
 * The video guide (how to move around DIORAMA). The video, its poster and its captions are not in the Pages build: the
 * app reserve has no room for them. They sit in the R2 bucket under `guide/<GUIDE_VERSION>/`, which the `/data/*` Function
 * serves at `/data/guide/<GUIDE_VERSION>/` from any data version (`functions/_lib/data.ts`). A new recording goes to a new
 * folder, and a pull request moves `GUIDE_VERSION` to it: the video always matches the app that links it.
 */
export const GUIDE_VERSION = '2026-12-28';
export const GUIDE_BASE = `/data/guide/${GUIDE_VERSION}/`;
/** The length of the video in seconds, as `scripts/record-guide.mjs` printed it. The first-visit hint shows it. */
export const GUIDE_SECONDS = 234;

/** `90` → `1:30`. */
export function clock(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The key that remembers a dismissed first-visit hint. It holds no personal data and never leaves the browser. */
export const HINT_KEY = 'diorama.guide.hint';

/** Whether the reader dismissed the hint before. Storage can be off or full: the hint then shows, and nothing breaks. */
export function hintDismissed(storage: Pick<Storage, 'getItem'> | null = safeStorage()): boolean {
  try {
    return storage?.getItem(HINT_KEY) === 'dismissed';
  } catch {
    return false;
  }
}

/** Remembers the dismissal, when storage allows it. */
export function dismissHint(storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    storage?.setItem(HINT_KEY, 'dismissed');
  } catch {
    // Storage off or full: the hint goes for this visit only.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

let linked: boolean | null = null;

/**
 * Whether the address asked for the guide with `?guide` (the README links `https://diorama.chscq.info/?guide`). Read once per
 * page, then dropped from the address, so a reload or a copied link does not open it again. The same answer every call.
 */
export function guideLinked(): boolean {
  if (linked !== null) return linked;
  const params = new URLSearchParams(window.location.search);
  linked = params.has('guide');
  if (linked) {
    params.delete('guide');
    const query = params.toString();
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  }
  return linked;
}
