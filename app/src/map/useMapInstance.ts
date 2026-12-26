import { useEffect, useRef, useState, type RefObject } from 'react';
import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { PMTiles, Protocol, TileType } from 'pmtiles';
import { LABEL_FONT_FACES } from './fonts';
import { contextLost } from './lostContext';
import { stipplePixels } from './stipple';
import type { MapHashView, Projection } from '../state/view';
import { startsWithPreview } from './basemap';
import { baseStyle, STIPPLE } from './style';

let globalsSet = false;
const pmtiles = new Protocol();

/**
 * Loads the archive at `url` (an absolute http URL) afresh. The protocol keeps each archive's header,
 * a failed one included, for the life of the page: a retry must replace that entry (`crossing.ts`).
 */
export function reloadArchive(url: string): void {
  pmtiles.add(new PMTiles(url));
}

/**
 * Reads the header of the archive at `url` (an absolute http URL) and, when it is a vector PMTiles
 * archive, registers it so a `pmtiles://` source reuses the header. Rejects when the file is missing or
 * is not one. The modern reference (#61, `reference.ts`) uses it to stay absent, silently, without one.
 */
export async function openArchive(url: string): Promise<void> {
  const archive = new PMTiles(url);
  const header = await archive.getHeader();
  if (header.tileType !== TileType.Mvt) throw new Error(`${url} is not a vector tile archive`);
  pmtiles.add(archive);
}

/**
 * Once per page: the worker is the same-origin file Vite emits, so MapLibre starts it directly and the
 * CSP needs no `blob:` (design 3.11); `pmtiles://` URLs read byte ranges of the static archives.
 */
function setGlobals(): void {
  if (globalsSet) return;
  maplibregl.setWorkerUrl(workerUrl);
  maplibregl.addProtocol('pmtiles', pmtiles.tile);
  globalsSet = true;
}

/** World view on the globe: the whole disc fits the shorter side of the map area. */
export function worldZoom(width: number, height: number): number {
  const side = Math.max(1, Math.min(width, height));
  return Math.min(2, Math.max(0, Math.log2((side * 0.9 * Math.PI) / 512)));
}
export const WORLD_CENTER: [number, number] = [20, 30];

/** MapLibre's name for each projection the reader can choose. */
export function projectionType(p: Projection): 'globe' | 'mercator' {
  return p === 'flat' ? 'mercator' : 'globe';
}

declare global {
  interface Window {
    /** Read-only handle for browser tests (TESTING.md): queries and camera moves only. */
    readonly __map?: maplibregl.Map;
    /** The same handle for the right map of compare mode (#158). */
    readonly __mapB?: maplibregl.Map;
  }
}

/**
 * Creates the map once in `container`, on the view a link asks for (`initial`; a missing centre or zoom
 * gives the world view), and removes it on unmount. It returns the map only after the style has loaded, so every hook that receives it can add sources, layers and filters at once. Map
 * events, sources and layers belong to those hooks (`usePolities`, and later #11, #12, #13, #15). `handle` names the
 * browser tests' handle on it; it must not change while the map lives.
 */
export function useMapInstance(container: RefObject<HTMLDivElement | null>, title: string, initial: MapHashView, handle: '__map' | '__mapB' = '__map'): maplibregl.Map | null {
  const [loaded, setLoaded] = useState<maplibregl.Map | null>(null);
  const [lost, setLost] = useState(false);
  if (lost) throw new Error('DIORAMA: the WebGL context was lost');
  // Seeds MapLibre's canvas label; `useCanvasTitle` keeps it current.
  const initialTitle = useRef(title);
  const initialView = useRef(initial);

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    setGlobals();
    const view = initialView.current;
    const map = new maplibregl.Map({
      container: el,
      style: { ...baseStyle(LABEL_FONT_FACES, startsWithPreview(view.zoom) ? 'preview' : 'full'), projection: { type: projectionType(view.projection) } },
      center: view.center ?? WORLD_CENTER,
      zoom: view.zoom ?? worldZoom(el.clientWidth, el.clientHeight),
      attributionControl: false, // The app's own line credits the data (credits/MapAttribution.tsx).
      maxPitch: 0,
      renderWorldCopies: false,
      locale: { 'Map.Title': initialTitle.current },
    });
    map.setMissingStyleImageResolver((id) => {
      if (id === STIPPLE && !map.hasImage(STIPPLE)) map.addImage(STIPPLE, stipplePixels());
    });
    let live = true;
    // A lost context leaves a blank canvas: report it, so the map area shows the error notice with Retry.
    map.on('webglcontextlost', () => live && contextLost(map, () => setLost(true)));
    map.once('load', () => {
      if (!live) return;
      Object.defineProperty(window, handle, { value: map, configurable: true, writable: false });
      setLoaded(map);
    });
    return () => {
      live = false;
      if (window[handle] === map) Reflect.deleteProperty(window, handle);
      map.remove();
      setLoaded(null);
    };
  }, [container, handle]);

  return loaded;
}

/** Keeps the canvas's accessible name in the active language. */
export function useCanvasTitle(map: maplibregl.Map | null, title: string): void {
  useEffect(() => {
    map?.getCanvas().setAttribute('aria-label', title);
  }, [map, title]);
}
