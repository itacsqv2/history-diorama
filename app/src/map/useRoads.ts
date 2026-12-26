import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { usePrefersReducedMotion } from '../state/motion';
import { EVENT_LAYERS } from './events';
import { fitPadding } from './flows';
import type { PaneRole } from './panes';
import { PLACE_LAYER_ORDER } from './places';
import { claimRoadClicks } from './roadClaims';
import { IDLE_ROADS, RoadController, roadAt, roadBounds, roadStale, type Road, type RoadHitMap, type RoadMap, type RoadSnapshot } from './roads';
import { coveredBelow, isTouch } from './selection';

/** What a click on a road line is told: the road, or null when the selection is cleared. */
export type RoadPick = (road: Road | null) => void;

/** The layers that win over a road: the event dots and halos, and the place squares (the voyage lines too, in `roadAt`). */
const ABOVE = [EVENT_LAYERS.dot, EVENT_LAYERS.halo, ...PLACE_LAYER_ORDER];

export interface RoadsState {
  snapshot: RoadSnapshot;
  retry(): void;
}

/**
 * The roads layer on the map (#270 PR 3, `roads.ts`). It draws the roads active at `t` while `on`, marks `selected`, and tells
 * `onPick` which road a click on a line chose. A click on a line is not given to the polity selection (`roadClaims`), and Escape
 * on the map clears the road. `onActive` is told the longest roads in view at the date, for the keyboard list in the panel. The file
 * loads on the first `on`, in the lazy map chunk.
 *
 * In compare mode (#158) both maps draw and pick the roads and report the ones in view. The left one (`role.lead`) clears a
 * road the date has left behind; only the active one is framed on a selected road.
 */
export function useRoads(map: MapLibreMap | null, t: number, span: number, on: boolean, selected: string | null, onPick: RoadPick, role: PaneRole, onActive?: (roads: Road[]) => void): RoadsState {
  const [snapshot, setSnapshot] = useState<RoadSnapshot>(IDLE_ROADS);
  const controller = useRef<RoadController | null>(null);
  const pick = useRef(onPick);
  const chosen = useRef(selected);
  const active = useRef(onActive);
  const roleNow = useRef(role);
  const reduced = usePrefersReducedMotion();
  const reducedNow = useRef(reduced);
  useLayoutEffect(() => {
    pick.current = onPick;
    chosen.current = selected;
    active.current = onActive;
    roleNow.current = role;
    reducedNow.current = reduced;
  });

  useLayoutEffect(() => {
    if (!map) return;
    const c = new RoadController(map as unknown as RoadMap, { onChange: setSnapshot, onActive: (roads) => active.current?.(roads) });
    controller.current = c;
    const hit = map as unknown as RoadHitMap;
    const onClick = (e: { point: { x: number; y: number }; originalEvent?: unknown }) => {
      const id = roadAt(hit, [e.point.x, e.point.y], isTouch(e.originalEvent), ABOVE);
      const road = id ? c.road(id) : null;
      if (road) pick.current(road);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && chosen.current !== null) pick.current(null);
    };
    const canvas = map.getCanvas();
    map.on('click', onClick);
    canvas.addEventListener('keydown', onKey);
    claimRoadClicks(map, (point, touch) => roadAt(hit, point, touch, ABOVE) !== null);
    return () => {
      claimRoadClicks(map, null);
      map.off('click', onClick);
      canvas.removeEventListener('keydown', onKey);
      c.dispose();
      controller.current = null;
      setSnapshot(IDLE_ROADS);
    };
  }, [map]);
  useLayoutEffect(() => {
    controller.current?.setActive(on);
  }, [map, on]);
  useEffect(() => {
    controller.current?.setView(t, span);
  }, [map, on, t, span]);
  useEffect(() => {
    controller.current?.setSelected(selected);
  }, [map, on, selected]);
  // A road whose layer is turned off, or that the date has left behind, is no longer selected: the panel never names a road the
  // map does not draw.
  useEffect(() => {
    if (!selected || !roleNow.current.lead) return;
    const road = controller.current?.road(selected);
    // Before the data is in there is no road to compare: only the layer being off clears the selection then.
    if (road ? roadStale(road, on, t, span) : !on) pick.current(null);
  }, [map, on, t, span, selected]);
  // A selected road is framed in the clear map, as a voyage is (`useFlows`): after two frames the sheet is open and the map has
  // resized to it. Reduced motion jumps.
  useEffect(() => {
    if (!map || !selected || !roleNow.current.active) return;
    const road = controller.current?.road(selected);
    if (!road) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const canvas = map.getCanvas().getBoundingClientRect();
        const topbar = document.querySelector('.topbar')?.getBoundingClientRect();
        const panel = document.querySelector('[data-testid="panel"]')?.getBoundingClientRect();
        const covered = coveredBelow(canvas, panel ?? null);
        const [w, s, e, n] = roadBounds(road);
        map.fitBounds([[w, s], [e, n]], { padding: fitPadding(canvas.top, topbar?.bottom ?? canvas.top, covered), maxZoom: 9, animate: !reducedNow.current });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [map, selected]);
  const retry = useCallback(() => controller.current?.retry(), []);
  return { snapshot, retry };
}
