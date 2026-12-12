import { useEffect, useState } from 'react';
import type { Selected } from '../panels/polity/store';

/**
 * Where the place view (#58, Q4) asks the map which polity holds a place at the drawn date. The answer
 * is the polity whose shown `polity-fill` lies under the place's point, so it needs no data beyond the
 * tiles the map already drew (lead's decision of 2026-12-11: the data stores no place-in-polity link).
 * The map provides the probe once it has loaded (`selection.ts`) and withdraws it when it stops; the
 * panel is a separate lazy chunk, so it asks through this module, as `lookup.ts` does for events.
 */

export type PolityHere =
  /** The polity drawn under the point, as the polity store selects it. */
  | { kind: 'polity'; selected: Selected }
  /** The point is on screen and no polity is drawn under it at this date. */
  | { kind: 'none' }
  /** The point is off screen, no archive is shown, or there is no map: nothing can be said. */
  | { kind: 'off' };

export interface PolityProbe {
  polityAt(point: readonly [number, number]): Promise<PolityHere>;
  /** Calls `listener` whenever the map has settled after a change (MapLibre `idle`); returns the unsubscribe. */
  onChange(listener: () => void): () => void;
}

const OFF: PolityHere = { kind: 'off' };

let current: PolityProbe | null = null;
const watchers = new Set<() => void>();

/** The map provides its probe, or withdraws it (null). */
export function providePolityProbe(probe: PolityProbe | null): void {
  current = probe;
  for (const w of watchers) w();
}

/** The map withdraws its probe when it stops; a probe provided since stays. */
export function withdrawPolityProbe(probe: PolityProbe): void {
  if (current === probe) providePolityProbe(null);
}

/** What the map says now about `point`; `off` while there is no map. */
export function polityAt(point: readonly [number, number]): Promise<PolityHere> {
  return current ? current.polityAt(point) : Promise.resolve(OFF);
}

/**
 * The polity under `point`, asked again each time the map settles: undefined until the first answer.
 * An answer for an older point, or an older map state, is dropped.
 */
export function usePolityAt(point: readonly [number, number] | null): PolityHere | undefined {
  const lon = point?.[0];
  const lat = point?.[1];
  const [answer, setAnswer] = useState<{ key: string; value: PolityHere } | null>(null);
  const key = `${lon},${lat}`;
  useEffect(() => {
    if (lon === undefined || lat === undefined) return;
    let asked = 0;
    let unsubscribe: (() => void) | null = null;
    const ask = () => {
      const n = ++asked;
      polityAt([lon, lat]).then(
        (value) => n === asked && setAnswer({ key, value }),
        () => n === asked && setAnswer({ key, value: OFF }),
      );
    };
    const watch = () => {
      unsubscribe?.();
      unsubscribe = current ? current.onChange(ask) : null;
      ask();
    };
    watchers.add(watch);
    watch();
    return () => {
      asked++;
      watchers.delete(watch);
      unsubscribe?.();
    };
  }, [key, lon, lat]);
  if (lon === undefined || lat === undefined) return OFF;
  return answer?.key === key ? answer.value : undefined;
}
