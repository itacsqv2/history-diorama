import { useCallback, useRef } from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useI18n } from '../i18n/I18n';
import { Notice } from '../shell/Notice';
import type { Lang } from '../state/lang';
import { borderNotice } from './failures';
import { useCanvasTitle, useMapInstance } from './useMapInstance';
import { usePolities } from './usePolities';
import { usePolitySelection } from './selection';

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
 * `crossing.ts`) and reports borders that failed to load, which the notice tells the reader about with
 * Retry (#12, `failures.ts`); `usePolitySelection` selects a polity and outlines it (#13, `selection.ts`).
 * The URL view state (#15) adds one line below.
 */
export default function MapView({ t, span, lang, title }: MapViewProps) {
  const container = useRef<HTMLDivElement>(null);
  const map = useMapInstance(container, title);
  useCanvasTitle(map, title);
  const borders = usePolities(map, t, span, lang);
  usePolitySelection(map, t);
  const tr = useI18n().t;
  const notice = borderNotice(borders.load, t, lang, tr);
  const focusMap = useCallback(() => map?.getCanvas().focus(), [map]);

  return (
    <>
      <div ref={container} className="map-canvas" data-testid="map-canvas" />
      <Notice
        text={notice?.text ?? null}
        hatchLabel={notice?.hatched ? tr('map.partial.hatch') : undefined}
        retryLabel={tr('map.retry')}
        onRetry={borders.retry}
        focusAfter={focusMap}
        testId="border-notice"
      />
    </>
  );
}
