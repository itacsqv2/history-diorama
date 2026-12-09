import { useRef } from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Lang } from '../state/lang';
import { useCanvasTitle, useMapInstance } from './useMapInstance';
import { usePolities } from './usePolities';

export interface MapViewProps {
  /** The timeline date (astronomical decimal year). */
  t: number;
  /** The timeline window in years. */
  span: number;
  lang: Lang;
  /** The map's accessible name in the active language. */
  title: string;
}

/**
 * The MapLibre map, loaded in its own chunk by `MapArea` (design 3.9, "Initial JS"). Each map feature
 * is one hook on the loaded map. `usePolities` draws the polities and crosses era boundaries (#11,
 * `crossing.ts`); failed tiles (#12), selection (#13) and the URL view state (#15) each add one line below.
 */
export default function MapView({ t, span, lang, title }: MapViewProps) {
  const container = useRef<HTMLDivElement>(null);
  const map = useMapInstance(container, title);
  useCanvasTitle(map, title);
  usePolities(map, t, span, lang);

  return <div ref={container} className="map-canvas" data-testid="map-canvas" />;
}
