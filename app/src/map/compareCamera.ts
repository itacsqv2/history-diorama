import { useEffect, type RefObject } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { setActiveRightCamera } from '../data/camera';
import { compareEdit, encodeCompare } from '../state/compare';
import { hashValue } from '../state/hash';
import { cameraControl, useHashChange } from '../state/useView';
import { mapFromHash, type Camera, type MapHashView, type Projection } from '../state/view';
import { urlWriter } from '../state/writer';

/** The view the right map opens on: its last camera, else the left map's from the link. */
export function rightStart(camera: Camera | null, hash: string, projection: Projection): MapHashView {
  return camera ? { center: camera.center, zoom: camera.zoom, projection } : { ...mapFromHash(hash), projection };
}

const cameraOf = (map: MapLibreMap): Camera => ({ center: [map.getCenter().lng, map.getCenter().lat], zoom: map.getZoom() });

/**
 * The right map's camera in the URL (#158): `cmp` follows its moves through the shared writer, as `c` and `z` follow
 * the left map's (`useCameraUrl`), and a hand-edited `cmp` moves it. While it is the active map, a tap on a region's
 * band moves it (`data/regionGoTo.ts`).
 */
export function useCompareCamera(map: MapLibreMap | null, cameraRef: RefObject<Camera | null>, active: boolean): void {
  useEffect(() => {
    if (!map) return;
    // A link keeps its own text until the reader moves the map; a comparison opened before the left map loaded has none.
    cameraRef.current ??= cameraOf(map);
    if (hashValue(window.location.hash, 'cmp') === null) urlWriter.set(encodeCompare(cameraRef.current));
    const onMove = () => {
      // The reader has just removed `cmp`: a move still running must not write it back.
      if (!cameraRef.current) return;
      cameraRef.current = cameraOf(map);
      urlWriter.set(encodeCompare(cameraRef.current));
    };
    map.on('move', onMove);
    return () => {
      map.off('move', onMove);
    };
  }, [map, cameraRef]);

  useEffect(() => {
    if (!map || !active) return;
    setActiveRightCamera(cameraControl(map));
    return () => setActiveRightCamera(null);
  }, [map, active]);

  useHashChange((hash, oldHash) => {
    if (!map) return;
    const { move } = compareEdit(oldHash, hash, cameraOf(map));
    if (move) map.jumpTo(move);
  });
}
