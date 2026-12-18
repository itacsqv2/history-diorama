import type { RendererId } from '../map/renderers';

/**
 * What the map's compact credit line names (issue #14, #201). The line names what the map draws: CC BY needs
 * visible credit for the data on screen, and Cliopatria draws nothing outside the political view.
 * - `borders`: the political view and the placeholders, as before the era registry.
 * - `noBorders`: the sea and land of Natural Earth with no polity layer (prehistory), and a paleogeography view
 *   before its first slice is drawn.
 * - `paleo`: the plate model of the slice on screen; `fossils` is true while the fossil cells (#203) are drawn on it, and
 *   the Paleobiology Database (CC0) is named then and only then.
 * - `none`: the deep view beyond 1 Ga and the cosmological view draw no map data, so the line names none; the credits button stays. The cosmological view credits its picture in its own caption (#198).
 */
export type MapCredit = { kind: 'borders' } | { kind: 'noBorders' } | { kind: 'paleo'; model: string; fossils: boolean } | { kind: 'none' };

export const BORDERS_CREDIT: MapCredit = { kind: 'borders' };

/** The credit for `renderer`; `model` is the name of the plate model of the slice on screen, if one is drawn. */
export function creditOf(renderer: RendererId, model: string | null, fossils = false): MapCredit {
  switch (renderer) {
    case 'prehistory':
      return { kind: 'noBorders' };
    case 'schematic':
    case 'cosmos':
      return { kind: 'none' };
    case 'paleogeography':
      return model ? { kind: 'paleo', model, fossils } : { kind: 'noBorders' };
    default:
      return BORDERS_CREDIT;
  }
}

export function sameCredit(a: MapCredit, b: MapCredit): boolean {
  return a.kind === b.kind && (a.kind !== 'paleo' || b.kind !== 'paleo' || (a.model === b.model && a.fossils === b.fossils));
}
