import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { pickLabel } from '@diorama/schema/labels';
import { goTo } from '../../data/regionGoTo';
import { REGION_CENTRES, REGION_TAP_ZOOM } from '../../data/regionCentres';
import { regionDensityOnce, type RegionDensity } from '../../data/regionDensity';
import { regionLinksOnce, type RegionLinksData, type RegionPin } from '../../data/regionLinks';
import { revealAt } from '../../data/reveal';
import type { MessageKey } from '../../i18n/catalogue';
import { useI18n } from '../../i18n/I18n';
import { eventWhen } from '../event/format';
import { useItemStore } from '../event/store';
import { arcPath, barsOf, bandPaths, eventsBetween, linksInWindow, mergeCells, pairCounts, pinsInWindow, sharedCap, spreadPins, verifiedLinks, verifiedPins } from './bandGeometry';
import { useLists } from './Lists';
import { REGION_KEYS } from './regionKeys';

/**
 * The region bands at the top of the sheet (#272, design "Here & meanwhile", option A). One strip per region on the
 * timeline's own window, with a needle at the date: the bar height is the events per year, the solid part of a bar
 * counts events dated to the year and checked, the stippled part the estimates (`certaintyOf`). The number at the end
 * of a row is the region's events near the date. The two lists stay below as the text equivalent, never removed:
 * the strips are decoration for the eye, and each row carries its numbers as text.
 *
 * The region of "Here" is marked. The strips read only `events/density-regions.json`; without it there are no bands.
 * The number counts the region's events in the window the strips show, checked or not. It is never below the pins the row
 * shows, so a row that has a pin never reads 0.
 *
 * PR 3 adds, from `events/region-links.json`: up to three pins on a strip, among the region's most relevant events
 * inside the window (not the three best of the window), each a button that opens the event (the date stays), solid
 * when the date is to the year and checked and hollow otherwise, named by its date at its own precision ("14th
 * century"); thin arcs with a dot at each end between two rows for events of two regions that the sources link and
 * that start within 25 years of each other, solid when both are certain and dashed otherwise; and a tap on a region's
 * name, which takes the map there. The arcs are decoration: a hidden list says which regions they join. "Verified
 * only" hides the pins of unreviewed events and the dashed arcs.
 */

/** Strip height in px: 28 on a wide screen, 24 on a phone (#293). The bars leave 1 px of baseline. */
const ROW_H = 28;
const ROW_H_NARROW = 24;
/** The phone layout, as the stylesheet's `max-width: 760px` rules. */
const NARROW_QUERY = '(max-width: 760px)';
/** The mark on the explanation toggle of the phone layout. */
const QUESTION = '?';
/** A pin keeps this far from the strip's ends, so its 24 px button stays inside. */
const PIN_EDGE = 12;
/** Pins of one strip keep at least this far apart: the size of a touch target. */
const PIN_GAP = 24;
/** How far an arc bulges sideways, in px. */
const ARC_BULGE = 14;
/** The width of the strip before it is measured, and in tests where nothing has a size. */
const FALLBACK_W = 240;
/** How far a pin may sit from its date before a leader tick marks the date, in px. */
const TICK_MIN = 2;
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

/** The files of the bands, loaded once for the page, the first time the sheet is open; null until each arrives. */
function useBandFiles(open: boolean): { density: RegionDensity | null; links: RegionLinksData | null; retry: () => void } {
  const [density, setDensity] = useState<RegionDensity | null>(null);
  const [links, setLinks] = useState<RegionLinksData | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void regionDensityOnce(REGIONS).then((d) => live && setDensity(d));
    void regionLinksOnce(REGIONS).then((l) => live && setLinks(l));
    return () => {
      live = false;
    };
  }, [open, attempt]);
  // The pins and links are the optional part: a failed load is offered again, the strips stay.
  const retry = useCallback(() => {
    setLinks(null);
    setAttempt((n) => n + 1);
  }, []);
  return { density, links, retry };
}

/** The sheet's bands: loads the file when the sheet first opens (a visit that never opens it never fetches it), then draws it. */
export const Bands = memo(function Bands({ t, span, open }: { t: number; span: number; open: boolean }) {
  const { density, links, retry } = useBandFiles(open);
  const { area, verified } = useLists();
  const narrow = useNarrow();
  const { link } = useItemStore();
  const onPin = useCallback((pin: RegionPin) => {
    // As a list row does: the map brings the event into view, the panel opens it, and the date stays (INV-1).
    revealAt([pin.lon, pin.lat], pin.id);
    link(pin.id, 'panel');
  }, [link]);
  const onGoTo = useCallback((region: string) => {
    const centre = REGION_CENTRES[region as keyof typeof REGION_CENTRES];
    if (centre) goTo(centre, REGION_TAP_ZOOM);
  }, []);
  // A closed sheet draws nothing, so a scrub with the sheet shut never recomputes the strips.
  return open ? <BandsView density={density} links={links} t={t} span={span} here={area?.kind === 'region' ? area.region : null} narrow={narrow} verified={verified} onPin={onPin} onGoTo={onGoTo} onRetry={retry} /> : null;
});

const noop = () => {};

/** A strip's pins in date order with their x in px, spread so that no two buttons overlap, and `at`, the x of their date. */
function spreadPinsOf(pins: readonly RegionPin[], start: number, end: number, width: number): { pin: RegionPin; x: number; at: number }[] {
  const byDate = [...pins].sort((a, b) => a.t - b.t);
  const at = byDate.map((p) => ((p.t - start) / (end - start)) * width);
  const xs = spreadPins(at, PIN_GAP, PIN_EDGE, width - PIN_EDGE);
  return byDate.map((pin, i) => ({ pin, x: xs[i], at: at[i] }));
}

export interface BandsViewProps {
  density: RegionDensity | null;
  /** The pins and links; null until they arrive, and when they could not load. */
  links?: RegionLinksData | null;
  t: number;
  span: number;
  here: string | null;
  narrow?: boolean;
  /** "Verified only" is on: unreviewed pins and the dashed arcs are hidden. */
  verified?: boolean;
  /** The retry of a failed pins-and-links load was pressed. */
  onRetry?: () => void;
  /** A pin was pressed. */
  onPin?: (pin: RegionPin) => void;
  /** A region's name was pressed. */
  onGoTo?: (region: string) => void;
}

/**
 * The bands for `density` at date `t` over `span`, with the region of "Here" marked. Null until there is a file with events.
 *
 * On a phone (`narrow`, #293) the sheet is only about 300 px tall, and ten strips alone fill it, which would push
 * "What is happening here" out of view. So the heading is a button and the strips start folded: the first event row
 * stays on screen, and one tap opens the strips. Open, the rows are 24 px, a region has a short name on one line (its
 * full name stays the accessible name and the title), the legend is one line, and the explanation sits behind a "?".
 */
export function BandsView({ density, links = null, t, span, here, narrow = false, verified = false, onPin = noop, onGoTo = noop, onRetry = noop }: BandsViewProps) {
  const { t: tr, lang } = useI18n();
  const bodyId = useId();
  const helpId = useId();
  const [unfolded, setUnfolded] = useState(false);
  const [help, setHelp] = useState(false);
  const shown = !narrow || unfolded;
  const rowH = narrow ? ROW_H_NARROW : ROW_H;
  // The rows exist once there is a file with events: that is when the strip can be measured and watched.
  const ready = density !== null && density.size > 0;
  const [strip, measured] = useWidth<HTMLSpanElement>(shown && ready);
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
      const inView = eventsBetween(density.get(region) ?? [], start, end);
      return { region, paths, count: Math.round(inView.certain + inView.estimate) };
    });
  }, [density, shown, start, end, width, rowH]);
  const pinsOf = useMemo(() => {
    const byRegion = new Map<string, RegionPin[]>();
    if (links && shown) for (const region of REGIONS) byRegion.set(region, pinsInWindow(verified ? verifiedPins(links.pins.get(region) ?? []) : (links.pins.get(region) ?? []), start, end));
    return byRegion;
  }, [links, shown, start, end, verified]);
  const arcs = useMemo(() => (links && shown ? linksInWindow(verified ? verifiedLinks(links.links) : links.links, start, end, t) : []), [links, shown, start, end, t, verified]);
  const hasArcs = arcs.length > 0;
  // Where the rows are on the page, so the arcs can join their centres: measured, since a name may wrap on a wide screen.
  const list = useRef<HTMLUListElement>(null);
  const [place, setPlace] = useState<{ left: number; height: number; centres: number[] }>({ left: 0, height: 0, centres: [] });
  // Measured when the rows, the width or the fonts change, not on every date: a scrub moves the arcs, not the rows.
  useLayoutEffect(() => {
    const ul = list.current;
    const first = strip.current;
    if (!ul || !first || !hasArcs) return;
    let live = true;
    const measure = () => {
      if (!live) return;
      const centres = [...ul.querySelectorAll(':scope > .band-row')].map((li) => (li as HTMLElement).offsetTop + (li as HTMLElement).offsetHeight / 2);
      setPlace((now) => {
        const same = now.left === first.offsetLeft && now.height === ul.offsetHeight && now.centres.join() === centres.join();
        return same ? now : { left: first.offsetLeft, height: ul.offsetHeight, centres };
      });
    };
    measure();
    void document.fonts?.ready.then(measure);
    return () => {
      live = false;
    };
  }, [hasArcs, ready, width, rowH, narrow, shown, strip, lang]);
  // No file, or a file with no event at all: no bands, and no empty frame either.
  if (!density || density.size === 0) return null;
  const names = REGIONS.map((region) => tr(REGION_KEYS[region as keyof typeof REGION_KEYS]));
  const pairs = [...pairCounts(arcs).values()];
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
              <li><svg width="14" height="10" aria-hidden="true"><rect width="14" height="10" className="band-certain" /></svg><span className="band-pin-mark band-pin-legend" aria-hidden="true" />{tr(narrow ? 'bands.certain.short' : 'bands.certain')}</li>
              <li><svg width="14" height="10" aria-hidden="true"><rect width="14" height="10" fill={`url(#${pattern})`} className="band-estimate" /></svg><span className="band-pin-mark band-pin-estimate band-pin-legend" aria-hidden="true" />{tr(narrow ? 'bands.estimate.short' : 'bands.estimate')}</li>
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
          <ul className="band-rows" data-testid="band-rows" ref={list}>
            {rows.map(({ region, paths, count: counted }, i) => {
              const pinned = spreadPinsOf(pinsOf.get(region) ?? [], start, end, width);
              // Never below the pins shown: the density rounds, and a pin is an event the row has.
              const count = Math.max(counted, pinned.length);
              const full = tr(REGION_KEYS[region as keyof typeof REGION_KEYS]);
              return (
                <li key={region} className={region === here ? 'band-row band-row-here' : 'band-row'} data-testid="band-row" data-region={region} data-count={count}>
                  <span className="band-name">
                    {narrow ? (
                      // The visible short name is part of the accessible name, which names the full region and the action.
                      <button type="button" className="band-name-button" title={full} data-testid="band-goto" onClick={() => onGoTo(region)}>
                        <span data-testid="band-short">{tr(SHORT_KEYS[region as keyof typeof SHORT_KEYS])}</span>
                        <span className="visually-hidden">{tr('bands.goto', { region: full })}</span>
                      </button>
                    ) : (
                      <button type="button" className="band-name-button" aria-label={tr('bands.goto', { region: full })} data-testid="band-goto" onClick={() => onGoTo(region)}>
                        {full}
                      </button>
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
                    {pinned.map(({ pin, x, at }) => {
                      const label = pickLabel(pin.title, lang)?.text ?? pin.id;
                      const when = eventWhen({ interval: { start: pin.t }, precisionYears: pin.precisionYears }, lang, tr).text;
                      const name = pin.certain ? `${label}, ${when}` : `${label}, ${when} (${tr('bands.estimate.short').toLowerCase()})`;
                      return (
                        <Fragment key={pin.id}>
                          {Math.abs(x - at) > TICK_MIN && <span className="band-pin-tick" style={{ left: at }} aria-hidden="true" data-testid="band-pin-tick" />}
                          <button type="button" className="band-pin" style={{ left: x }} aria-label={name} title={name} data-testid="band-pin" data-id={pin.id} data-certain={pin.certain ? 'true' : 'false'} onClick={() => onPin(pin)}>
                            <span className={pin.certain ? 'band-pin-mark' : 'band-pin-mark band-pin-estimate'} aria-hidden="true" />
                          </button>
                        </Fragment>
                      );
                    })}
                  </span>
                  <span className="band-count" data-testid="band-count">
                    <span aria-hidden="true">{count}</span>
                    <span className="visually-hidden">{tr('bands.count', { count })}</span>
                  </span>
                </li>
              );
            })}
            {arcs.length > 0 && place.centres.length === REGIONS.length && (
              <li className="band-arcs-item" aria-hidden="true">
                <svg className="band-arcs" width={place.left + width} height={place.height} data-testid="band-arcs">
                  {arcs.map((l) => {
                    const x = place.left + ((l.t - start) / (end - start)) * width;
                    const bulge = x > place.left + width / 2 ? -ARC_BULGE : ARC_BULGE;
                    const kind = l.certain ? 'certain' : 'estimate';
                    return (
                      <g key={`${l.a}-${l.b}-${l.t}-${kind}`} className="band-arc-group">
                        <path d={arcPath(x, place.centres[l.a], place.centres[l.b], bulge)} className={`band-arc band-arc-${kind}`} data-testid="band-arc" />
                        <circle cx={x} cy={place.centres[l.a]} r="2.5" className="band-arc-dot" data-testid="band-arc-dot" />
                        <circle cx={x} cy={place.centres[l.b]} r="2.5" className="band-arc-dot" data-testid="band-arc-dot" />
                      </g>
                    );
                  })}
                </svg>
              </li>
            )}
          </ul>
          {links?.failed && (
            <p className="list-area band-retry" data-testid="band-retry">
              {tr('bands.failed')}
              <button type="button" className="band-retry-button" onClick={onRetry}>{tr('bands.retry')}</button>
            </p>
          )}
          {pairs.length > 0 && (
            <ul className="visually-hidden" aria-label={tr('bands.links')} data-testid="band-links">
              {pairs.map(({ a, b, count }) => <li key={`${a}-${b}`}>{tr('bands.link', { a: names[a], b: names[b], count })}</li>)}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
