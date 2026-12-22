import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { regionDensityOnce, type RegionDensity } from '../../data/regionDensity';
import type { MessageKey } from '../../i18n/catalogue';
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

/** Strip height in px: 28 on a wide screen, 24 on a phone (#293). The bars leave 1 px of baseline. */
const ROW_H = 28;
const ROW_H_NARROW = 24;
/** The phone layout, as the stylesheet's `max-width: 760px` rules. */
const NARROW_QUERY = '(max-width: 760px)';
/** The mark on the explanation toggle of the phone layout. */
const QUESTION = '?';
/** The width of the strip before it is measured, and in tests where nothing has a size. */
const FALLBACK_W = 240;
/** The window around the date that the number counts, as a share of the span: the engine's `FOCUS_FRACTION`. */
export const NEAR_FRACTION = 1 / 20;
const REGIONS = Object.keys(REGION_KEYS);

/** The short names of the phone layout, one line each; the full name stays the accessible name. */
const SHORT_KEYS: Record<keyof typeof REGION_KEYS, MessageKey> = {
  europe: 'region.short.europe',
  'west-asia-north-africa': 'region.short.west-asia-north-africa',
  'sub-saharan-africa': 'region.short.sub-saharan-africa',
  'central-asia': 'region.short.central-asia',
  'south-asia': 'region.short.south-asia',
  'east-asia': 'region.short.east-asia',
  'southeast-asia': 'region.short.southeast-asia',
  'northern-america': 'region.short.northern-america',
  'latin-america-caribbean': 'region.short.latin-america-caribbean',
  oceania: 'region.short.oceania',
};

/** Whether the screen is a phone's. False where there is no `matchMedia` (the server render, tests). */
function useNarrow(): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof matchMedia === 'undefined') return () => {};
      const query = matchMedia(NARROW_QUERY);
      query.addEventListener('change', notify);
      return () => query.removeEventListener('change', notify);
    },
    () => typeof matchMedia !== 'undefined' && matchMedia(NARROW_QUERY).matches,
    () => false,
  );
}

/** The width of the element `ref` is on, kept current. `attached` changes when the element comes or goes. */
function useWidth<T extends HTMLElement>(attached: boolean): [React.RefObject<T | null>, number] {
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
  }, [attached]);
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
  const narrow = useNarrow();
  // A closed sheet draws nothing, so a scrub with the sheet shut never recomputes the strips.
  return open ? <BandsView density={density} t={t} span={span} here={area?.kind === 'region' ? area.region : null} narrow={narrow} /> : null;
});

/**
 * The bands for `density` at date `t` over `span`, with the region of "Here" marked. Null until there is a file with events.
 *
 * On a phone (`narrow`, #293) the sheet is only about 300 px tall, and ten strips alone fill it, which would push
 * "What is happening here" out of view. So the heading is a button and the strips start folded: the first event row
 * stays on screen, and one tap opens the strips. Open, the rows are 24 px, a region has a short name on one line (its
 * full name stays the accessible name and the title), the legend is one line, and the explanation sits behind a "?".
 */
export function BandsView({ density, t, span, here, narrow = false }: { density: RegionDensity | null; t: number; span: number; here: string | null; narrow?: boolean }) {
  const { t: tr } = useI18n();
  const bodyId = useId();
  const helpId = useId();
  const [unfolded, setUnfolded] = useState(false);
  const [help, setHelp] = useState(false);
  const shown = !narrow || unfolded;
  const rowH = narrow ? ROW_H_NARROW : ROW_H;
  const [strip, measured] = useWidth<HTMLSpanElement>(shown);
  const width = measured > 0 ? measured : FALLBACK_W;
  const pattern = `band-stipple-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const start = t - span / 2;
  const end = t + span / 2;
  const rows = useMemo(() => {
    if (!density || !shown) return [];
    const merged = REGIONS.map((region) => mergeCells(density.get(region) ?? [], start, end, width));
    const cap = sharedCap(merged);
    return REGIONS.map((region, i) => {
      const paths = bandPaths(barsOf(merged[i], cap, rowH - 4), rowH - 1);
      const near = eventsBetween(density.get(region) ?? [], t - (span * NEAR_FRACTION) / 2, t + (span * NEAR_FRACTION) / 2);
      return { region, paths, count: Math.round(near.certain + near.estimate) };
    });
  }, [density, shown, start, end, width, t, span, rowH]);
  // No file, or a file with no event at all: no bands, and no empty frame either.
  if (!density || density.size === 0) return null;
  const heading = tr('panel.bands');
  return (
    <section className={narrow ? 'panel-section bands bands-narrow' : 'panel-section bands'} aria-labelledby="bands-heading" data-testid="bands">
      <h2 id="bands-heading">
        {narrow ? (
          <button type="button" className="bands-fold" aria-expanded={shown} aria-controls={bodyId} data-testid="bands-fold" onClick={() => setUnfolded((u) => !u)}>
            {heading}
          </button>
        ) : (
          heading
        )}
      </h2>
      {shown && (
        <div id={bodyId} data-testid="bands-body">
          {!narrow && <p className="list-area">{tr('bands.note')}</p>}
          <div className="band-key">
            <ul className="band-legend" aria-label={tr('bands.legend')} data-testid="band-legend">
              <li><svg width="14" height="10" aria-hidden="true"><rect width="14" height="10" className="band-certain" /></svg>{tr(narrow ? 'bands.certain.short' : 'bands.certain')}</li>
              <li><svg width="14" height="10" aria-hidden="true"><rect width="14" height="10" fill={`url(#${pattern})`} className="band-estimate" /></svg>{tr(narrow ? 'bands.estimate.short' : 'bands.estimate')}</li>
            </ul>
            {narrow && (
              <button type="button" className="band-help-toggle" aria-expanded={help} aria-controls={helpId} aria-label={tr('bands.help')} data-testid="bands-help-toggle" onClick={() => setHelp((h) => !h)}>
                {QUESTION}
              </button>
            )}
          </div>
          {narrow && help && (
            <div id={helpId} className="band-help" data-testid="bands-help">
              <p className="list-area">{tr('bands.note')}</p>
              <p className="list-area">{tr('bands.certain')}</p>
              <p className="list-area">{tr('bands.estimate')}</p>
            </div>
          )}
          <ul className="band-rows" data-testid="band-rows">
            {rows.map(({ region, paths, count }, i) => {
              const full = tr(REGION_KEYS[region as keyof typeof REGION_KEYS]);
              return (
                <li key={region} className={region === here ? 'band-row band-row-here' : 'band-row'} data-testid="band-row" data-region={region} data-count={count}>
                  <span className="band-name" title={narrow ? full : undefined}>
                    {narrow ? (
                      <>
                        <span aria-hidden="true" data-testid="band-short">{tr(SHORT_KEYS[region as keyof typeof SHORT_KEYS])}</span>
                        <span className="visually-hidden">{full}</span>
                      </>
                    ) : (
                      full
                    )}
                  </span>
                  <span className="band-strip" style={{ height: rowH }} ref={i === 0 ? strip : undefined}>
                    <svg width={width} height={rowH} viewBox={`0 0 ${width} ${rowH}`} aria-hidden="true" focusable="false">
                      {i === 0 && (
                        <defs>
                          <pattern id={pattern} width="4" height="4" patternUnits="userSpaceOnUse">
                            <rect width="4" height="4" className="band-paper" />
                            <circle cx="2" cy="2" r="0.9" className="band-dot" />
                          </pattern>
                        </defs>
                      )}
                      <line x1="0" x2={width} y1={rowH - 0.5} y2={rowH - 0.5} className="band-base" />
                      {paths.estimate !== '' && <path d={paths.estimate} fill={`url(#${pattern})`} className="band-estimate" />}
                      {paths.certain !== '' && <path d={paths.certain} className="band-certain" />}
                      <line x1={width / 2} x2={width / 2} y1="0" y2={rowH} className="band-needle" />
                    </svg>
                  </span>
                  <span className="band-count" data-testid="band-count">
                    <span aria-hidden="true">{count}</span>
                    <span className="visually-hidden">{tr('bands.count', { count })}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
