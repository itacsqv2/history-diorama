import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { regionDensityOnce, type RegionDensity } from '../../data/regionDensity';
import { useI18n } from '../../i18n/I18n';
import { barsOf, bandPaths, eventsBetween, mergeCells, sharedCap } from './bandGeometry';
import { REGION_KEYS, useLists } from './Lists';

/**
 * The region bands at the top of the sheet (#272, design "Here & meanwhile", option A). One strip per region on the
 * timeline's own window, with a needle at the date: the bar height is the events per year, the solid part of a bar
 * counts events dated to the year and checked, the stippled part the estimates (`certaintyOf`). The number at the end
 * of a row is the region's events near the date. The two lists stay below as the text equivalent, never removed:
 * the strips are decoration for the eye, and each row carries its numbers as text.
 *
 * The region of "Here" is marked. The strips read only `events/density-regions.json`; without it there are no bands.
 */

/** Strip height in px: 28 on a phone and a desktop alike (design). The bars leave 1 px of baseline. */
const ROW_H = 28;
/** The width of the strip before it is measured, and in tests where nothing has a size. */
const FALLBACK_W = 240;
/** The window around the date that the number counts, as a share of the span: the engine's `FOCUS_FRACTION`. */
export const NEAR_FRACTION = 1 / 20;
const REGIONS = Object.keys(REGION_KEYS);

/** The width of the element `ref` is on, kept current. */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(Math.round(el.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** The density file, loaded once for the page, the first time the sheet is open; null until it arrives. */
function useRegionDensity(open: boolean): RegionDensity | null {
  const [density, setDensity] = useState<RegionDensity | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void regionDensityOnce(REGIONS).then((d) => live && setDensity(d));
    return () => {
      live = false;
    };
  }, [open]);
  return density;
}

/** The sheet's bands: loads the file when the sheet first opens (a visit that never opens it never fetches it), then draws it. */
export const Bands = memo(function Bands({ t, span, open }: { t: number; span: number; open: boolean }) {
  const density = useRegionDensity(open);
  const { area } = useLists();
  // A closed sheet draws nothing, so a scrub with the sheet shut never recomputes the strips.
  return open ? <BandsView density={density} t={t} span={span} here={area?.kind === 'region' ? area.region : null} /> : null;
});

/** The bands for `density` at date `t` over `span`, with the region of "Here" marked. Null until there is a file with events. */
export function BandsView({ density, t, span, here }: { density: RegionDensity | null; t: number; span: number; here: string | null }) {
  const { t: tr } = useI18n();
  const [strip, measured] = useWidth<HTMLSpanElement>();
  const width = measured > 0 ? measured : FALLBACK_W;
  const pattern = `band-stipple-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const start = t - span / 2;
  const end = t + span / 2;
  const rows = useMemo(() => {
    if (!density) return [];
    const merged = REGIONS.map((region) => mergeCells(density.get(region) ?? [], start, end, width));
    const cap = sharedCap(merged);
    return REGIONS.map((region, i) => {
      const paths = bandPaths(barsOf(merged[i], cap, ROW_H - 4), ROW_H - 1);
      const near = eventsBetween(density.get(region) ?? [], t - (span * NEAR_FRACTION) / 2, t + (span * NEAR_FRACTION) / 2);
      return { region, paths, count: Math.round(near.certain + near.estimate) };
    });
  }, [density, start, end, width, t, span]);
  // No file, or a file with no event at all: no bands, and no empty frame either.
  if (!density || density.size === 0) return null;
  return (
    <section className="panel-section bands" aria-labelledby="bands-heading" data-testid="bands">
      <h2 id="bands-heading">{tr('panel.bands')}</h2>
      <p className="list-area">{tr('bands.note')}</p>
      <ul className="band-legend" aria-label={tr('bands.legend')} data-testid="band-legend">
        <li><svg width="14" height="10" aria-hidden="true"><rect width="14" height="10" className="band-certain" /></svg>{tr('bands.certain')}</li>
        <li><svg width="14" height="10" aria-hidden="true"><rect width="14" height="10" fill={`url(#${pattern})`} className="band-estimate" /></svg>{tr('bands.estimate')}</li>
      </ul>
      <ul className="band-rows" data-testid="band-rows">
        {rows.map(({ region, paths, count }, i) => (
          <li key={region} className={region === here ? 'band-row band-row-here' : 'band-row'} data-testid="band-row" data-region={region} data-count={count}>
            <span className="band-name">{tr(REGION_KEYS[region as keyof typeof REGION_KEYS])}</span>
            <span className="band-strip" ref={i === 0 ? strip : undefined}>
              <svg width={width} height={ROW_H} viewBox={`0 0 ${width} ${ROW_H}`} aria-hidden="true" focusable="false">
                {i === 0 && (
                  <defs>
                    <pattern id={pattern} width="4" height="4" patternUnits="userSpaceOnUse">
                      <rect width="4" height="4" className="band-paper" />
                      <circle cx="2" cy="2" r="0.9" className="band-dot" />
                    </pattern>
                  </defs>
                )}
                <line x1="0" x2={width} y1={ROW_H - 0.5} y2={ROW_H - 0.5} className="band-base" />
                {paths.estimate !== '' && <path d={paths.estimate} fill={`url(#${pattern})`} className="band-estimate" />}
                {paths.certain !== '' && <path d={paths.certain} className="band-certain" />}
                <line x1={width / 2} x2={width / 2} y1="0" y2={ROW_H} className="band-needle" />
              </svg>
            </span>
            <span className="band-count" data-testid="band-count">
              <span aria-hidden="true">{count}</span>
              <span className="visually-hidden">{tr('bands.count', { count })}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
