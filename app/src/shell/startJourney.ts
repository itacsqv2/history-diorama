import { hashWith } from '../state/hash';
import { encodeJourney } from '../state/journeyKey';

/** Opens a journey at its first step by setting `j` in the hash, as a pasted link would (#271). */
export function startJourney(id: string): void {
  window.location.hash = hashWith(window.location.hash, encodeJourney({ id, n: 1 }));
}
