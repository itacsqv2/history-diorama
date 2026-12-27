import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { usePrefersReducedMotion } from '../state/motion';
import { EVENT_LAYERS } from './events';
import { claimFlowClicks, FlowController, fitPadding, flowAt, flowBounds, flowStale, IDLE_FLOWS, type Flow, type FlowHitMap, type FlowMap, type FlowSnapshot } from './flows';
import type { PaneInput, PaneRole } from './panes';
import { PLACE_LAYER_ORDER } from './places';
import { coveredBelow, isTouch } from './selection';

/** What a click on a flow line is told: the flow, or null when the selection is cleared. */
export type FlowPick = (flow: Flow | null) => void;

/** The layers that win over a line: the event dots and halos, and the place squares. */
const ABOVE = [EVENT_LAYERS.dot, EVENT_LAYERS.halo, ...PLACE_LAYER_ORDER];

export interface FlowsState {
  snapshot: FlowSnapshot;
  retry(): void;
}

/**
 * The flows layer on the map (#270 PR 2, `flows.ts`). It draws the voyages active at `t` while `on`, marks `selected`, and tells
 * `onPick` which flow a click on a line chose. A click on a line is not given to the polity selection (`flowClaims`), and Escape
 * on the map clears the flow. `onFlows` is told the voyages active at the date, for the keyboard list in the panel, and whether the file holds a foundation and a trade flow, for the legend. The file loads on the first `on`, in the lazy map chunk.
 *
 * In compare mode (#158) both maps draw, pick and report the flows (`PaneReports` merges the reports). The left one
 * clears a flow the date has left behind, or the right one while only it has the file (`clearsFlow`); only the active one is framed on a selected flow.
 */
export function useFlows(map: MapLibreMap | null, t: number, span: number, on: boolean, selected: string | null, onPick: FlowPick, role: PaneRole, { onFlows: onActive, clearsFlow }: PaneInput): FlowsState {
  const [snapshot, setSnapshot] = useState<FlowSnapshot>(IDLE_FLOWS);
  const controller = useRef<FlowController | null>(null);
  const reduced = usePrefersReducedMotion();
  const reducedNow = useRef(reduced);
  const pick = useRef(onPick);
  const chosen = useRef(selected);
  const active = useRef(onActive);
  const roleNow = useRef(role);
  useLayoutEffect(() => {
    reducedNow.current = reduced;
    pick.current = onPick;
    chosen.current = selected;
    active.current = onActive;
    roleNow.current = role;
  });

  useLayoutEffect(() => {
    if (!map) return;
    const c = new FlowController(map as unknown as FlowMap, { onChange: setSnapshot, onActive: (flows, foundations, trade) => active.current?.(flows, foundations, trade), reducedMotion: () => reducedNow.current });
    controller.current = c;
    const hit = map as unknown as FlowHitMap;
    const onClick = (e: { point: { x: number; y: number }; originalEvent?: unknown }) => {
      const id = flowAt(hit, [e.point.x, e.point.y], isTouch(e.originalEvent), ABOVE);
      const flow = id ? c.flow(id) : null;
      if (flow) pick.current(flow);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && chosen.current !== null) pick.current(null);
    };
    const canvas = map.getCanvas();
    map.on('click', onClick);
    canvas.addEventListener('keydown', onKey);
    claimFlowClicks(map, (point, touch) => flowAt(hit, point, touch, ABOVE) !== null);
    return () => {
      claimFlowClicks(map, null);
      map.off('click', onClick);
      canvas.removeEventListener('keydown', onKey);
      c.dispose();
      controller.current = null;
      setSnapshot(IDLE_FLOWS);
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
  // A voyage whose layer is turned off, or that the date has left behind, is no longer selected (#270 PR 3 review M2).
  useEffect(() => {
    if (!selected || !clearsFlow()) return;
    const flow = controller.current?.flow(selected);
    // Before the data is in there is no flow to compare: only the layer being off clears the selection then. The status is a
    // dependency, so a file that arrives late, or after Retry, clears a flow the date left behind in the meantime.
    if (flow ? flowStale(flow, on, t, span) : !on) pick.current(null);
  }, [map, on, t, span, selected, clearsFlow, snapshot.status]);
  // A selected voyage is framed in the clear map: under the top bar and above the phone sheet. Two frames after the selection the
  // sheet is open and the map has resized to it (the same wait as the reveal of an event, `revealCamera`). Reduced motion jumps.
  useEffect(() => {
    if (!map || !selected || !roleNow.current.active) return;
    const flow = controller.current?.flow(selected);
    if (!flow) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const canvas = map.getCanvas().getBoundingClientRect();
        const topbar = document.querySelector('.topbar')?.getBoundingClientRect();
        const panel = document.querySelector('[data-testid="panel"]')?.getBoundingClientRect();
        const covered = coveredBelow(canvas, panel ?? null);
        const [w, s, e, n] = flowBounds(flow);
        map.fitBounds([[w, s], [e, n]], { padding: fitPadding(canvas.top, topbar?.bottom ?? canvas.top, covered), maxZoom: 8, animate: !reducedNow.current });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [map, selected]);
  useEffect(() => {
    controller.current?.motionChanged();
  }, [reduced]);
  const retry = useCallback(() => controller.current?.retry(), []);
  return { snapshot, retry };
}
