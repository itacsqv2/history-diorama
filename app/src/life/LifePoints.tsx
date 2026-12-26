import { PRESENT } from '@diorama/time';
import { Popup, type Map as MapLibreMap } from 'maplibre-gl';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useI18n } from '../i18n/I18n';
import type { Translate } from '../i18n/catalogue';
import type { Lang } from '../state/lang';
import { formatAge } from '../timeline/geologic';
import { stageAt } from './life';
import { collectionUrl, LifePointsLayer, pointsFor, setDrawnIds, type PointHit, type PointsMap } from './mapPoints';
import { useLife } from './useLife';

interface Props {
  map: MapLibreMap;
  t: number;
  /** The slice on screen: its age picks the position of each point. */
  sliceAgeMa: number;
  /** False for the right map of compare mode (#158): the panel's marks follow the left map's points, which are the same. */
  lead?: boolean;
  /** How many points are drawn, for the card's line and the credit. */
  onDrawn(count: number): void;
}

/** The popup of a click: each group under the pointer, with its collection's age range and a link to the collection. Built with text nodes only. */
function popupContent(hits: readonly PointHit[], lang: Lang, tr: Translate): HTMLElement {
  const root = document.createElement('div');
  root.className = 'life-popup';
  root.dataset.testid = 'life-popup';
  for (const h of hits) {
    const item = document.createElement('p');
    const name = document.createElement('strong');
    name.lang = 'la';
    name.textContent = h.name;
    const link = document.createElement('a');
    link.href = collectionUrl(h.collection);
    link.target = '_blank';
    link.rel = 'noreferrer noopener';
    link.textContent = tr('map.life.point.link', { id: h.collection });
    item.append(name, ' ', tr('map.life.point.text', { from: formatAge(h.max, lang), to: formatAge(h.min, lang) }), ' ', link);
    root.append(item);
  }
  return root;
}

/**
 * The map points of the first known fossils (#247, PR 3). Draws nothing itself: it fills one MapLibre source with the points of the
 * stage under the date on the slice on screen, and removes it when it unmounts (the layer switch off, or leaving deep time). The data
 * is the same shared file as the panel and the ticks (`useLife`).
 */
export default function LifePoints({ map, t, sliceAgeMa, lead = true, onDrawn }: Props) {
  const { lang, t: tr } = useI18n();
  const { life, intervals } = useLife();
  const ageMa = (PRESENT - t) / 1e6;
  // Keyed on the stage, not the date: a step inside a stage keeps the points and the open popup.
  const stageId = life ? (stageAt(intervals, ageMa)?.id ?? null) : null;
  const points = useMemo(() => (life && stageId ? pointsFor(life, { id: stageId }, sliceAgeMa) : []), [life, stageId, sliceAgeMa]);

  const popup = useRef<Popup | null>(null);
  const textRef = useRef({ lang, tr });
  useLayoutEffect(() => {
    textRef.current = { lang, tr };
  }, [lang, tr]);
  const layer = useRef<LifePointsLayer | null>(null);
  useLayoutEffect(() => {
    const l = new LifePointsLayer(map as unknown as PointsMap, (hits, at) => {
      popup.current?.remove();
      const where = at ?? [0, 0];
      popup.current = new Popup({ closeButton: true, maxWidth: '280px', className: 'life-popup-host' })
        .setLngLat(where)
        .setDOMContent(popupContent(hits, textRef.current.lang, textRef.current.tr))
        .addTo(map);
    });
    layer.current = l;
    return () => {
      popup.current?.remove();
      popup.current = null;
      l.dispose();
      layer.current = null;
      if (lead) setDrawnIds([]);
      onDrawn(0);
    };
    // `onDrawn` is the parent's state setter: it does not change. Nor does `lead`: a map keeps its side.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map]);
  useLayoutEffect(() => {
    popup.current?.remove();
    // Nothing is made until the file is in: a map with no points has no layer.
    if (!life) return;
    layer.current?.set(points);
    if (lead) setDrawnIds(points.map((p) => p.id));
    onDrawn(points.length);
  }, [life, points, lead, onDrawn]);
  useEffect(() => {
    popup.current?.remove();
  }, [lang]);
  return null;
}
