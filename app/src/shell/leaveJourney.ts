import { encodeJourney } from '../state/journeyKey';
import { urlWriter } from '../state/writer';

/** Where focus goes when a journey opened from a link, with nothing focused: the map, then the timeline. */
const FALLBACKS = ['[data-testid="map-canvas"] canvas', '[data-testid="timeline-axis"]'];

/** What has focus now, to give it back when the journey is left. */
export function currentOpener(): Element | null {
  const active = document.activeElement;
  return active && active !== document.body ? active : null;
}

/**
 * Leaves the journey (#271): `j` leaves the hash and the view stays, the shell forgets the link, and focus goes back to
 * what had it when the journey opened, else to the map or the timeline. One helper for every way out: the Leave button,
 * Escape, and the notices for a file or a chunk that did not load.
 */
export function leaveJourney(opener: Element | null, onLeave: () => void): void {
  urlWriter.set(encodeJourney(null));
  onLeave();
  const targets = [opener, ...FALLBACKS.map((selector) => document.querySelector(selector))];
  for (const target of targets) {
    if (target instanceof HTMLElement && target.isConnected) {
      target.focus();
      if (document.activeElement === target) return;
    }
  }
}
