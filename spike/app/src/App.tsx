import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type HistoricalEvent, type QueryResult, SpatiotemporalEngine } from './engine/engine';
import { PRESENT, eraOf, formatYear } from './engine/time';
import { type MapMove, MapView, highlightPolity } from './map/MapView';
import { Panels, datedLabel } from './panels/Panels';
import { Timeline } from './timeline/Timeline';
import { CosmicView } from './deep/CosmicView';
import { type ViewState, fromHash, toHash } from './state';

const EMPTY: QueryResult = { resolution: 'century', focus: { start: 0, end: 0 }, markers: [], here: [], meanwhile: [] };

export default function App() {
  const initial = useMemo(() => fromHash(location.hash), []);
  const [view, setView] = useState<ViewState>(initial);
  const [move, setMove] = useState<MapMove | null>(null);
  const [engine, setEngine] = useState<SpatiotemporalEngine | null>(null);
  const [changeYears, setChangeYears] = useState<number[]>([]);
  const [panelsOpen, setPanelsOpen] = useState(() => window.innerWidth > 760);
  const [flyTo, setFlyTo] = useState<{ center: [number, number]; zoom: number; seq: number } | null>(null);
  const [polity, setPolity] = useState<{ name: string; from: number; to: number; wikidata: string } | null>(null);
  const [query, setQuery] = useState('');
  const flySeq = useRef(0);

  useEffect(() => {
    Promise.all([
      fetch('/data/events-1400-1600.json').then((r) => r.json() as Promise<HistoricalEvent[]>),
      fetch('/tiles/polities.changes.json').then((r) => r.json() as Promise<number[]>),
    ]).then(([events, changes]) => {
      setEngine(new SpatiotemporalEngine(events));
      setChangeYears(changes);
    });
  }, []);

  // URL mirrors the view; replaceState so scrubbing does not flood history.
  useEffect(() => {
    const id = setTimeout(() => history.replaceState(null, '', toHash(view)), 150);
    return () => clearTimeout(id);
  }, [view]);

  const era = eraOf(view.t);
  const result = useMemo(() => {
    if (!engine || !move || era !== 'history') return EMPTY;
    // On the globe at low zoom only the facing hemisphere is "here".
    const horizon = view.projection === 'globe' && move.zoom < 3 ? { center: move.center, radiusDeg: 75 } : undefined;
    return engine.query({ t: view.t, span: view.span, bbox: move.bbox, zoom: move.zoom, horizon });
  }, [engine, move, view.t, view.span, view.projection, era]);

  const allEvents = useMemo(() => engine?.all ?? [], [engine]);
  const eventStarts = useMemo(() => Float64Array.from(allEvents.map((e) => e.interval.start)).sort(), [allEvents]);
  const selected = useMemo(() => allEvents.find((e) => e.id === view.selected) ?? null, [allEvents, view.selected]);
  const atPlace = useMemo(() => {
    if (!selected) return [];
    return allEvents
      .filter((e) => e.id !== selected.id && Math.abs(e.lat - selected.lat) < 0.004 && Math.abs(e.lon - selected.lon) < 0.006)
      .sort((a, b) => a.interval.start - b.interval.start)
      .slice(0, 12);
  }, [allEvents, selected]);

  const setTime = useCallback((t: number) => setView((v) => ({ ...v, t })), []);
  const setSpan = useCallback((span: number) => setView((v) => ({ ...v, span })), []);
  const onMove = useCallback((m: MapMove) => {
    setMove(m);
    setView((v) => ({ ...v, center: m.center, zoom: m.zoom }));
  }, []);

  const select = (id: string | null) => setView((v) => ({ ...v, selected: id }));
  const fly = (center: [number, number], zoom: number) => setFlyTo({ center, zoom, seq: ++flySeq.current });

  const searchHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 3) return [];
    return allEvents.filter((e) => e.title.toLowerCase().includes(q)).slice(0, 8);
  }, [allEvents, query]);

  useEffect(() => highlightPolity(polity?.wikidata || null), [polity]);

  return (
    <div className={`app era-${era}`}>
      {era === 'cosmic' ? (
        <CosmicView t={view.t} />
      ) : (
        <MapView
          initialCenter={initial.center}
          initialZoom={initial.zoom}
          projection={view.projection}
          t={view.t}
          era={era}
          changeYears={changeYears}
          markers={result.markers}
          selected={view.selected}
          flyTo={flyTo}
          onMove={onMove}
          onSelectEvent={(id) => select(id)}
          onSelectPolity={setPolity}
        />
      )}

      <header className="topbar">
        <div className="wordmark">
          Diorama<span>the world through time</span>
        </div>
        <div className="search">
          <input
            type="search"
            placeholder="Search events and places"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search"
            data-testid="search"
          />
          {searchHits.length > 0 && (
            <ol className="search-hits" data-testid="search-hits">
              {searchHits.map((e) => (
                <li key={e.id}>
                  <button
                    onClick={() => {
                      setQuery('');
                      setView((v) => ({ ...v, t: (e.interval.start + e.interval.end) / 2, selected: e.id }));
                      fly([e.lon, e.lat], Math.max(move?.zoom ?? 0, 12));
                      setPanelsOpen(true);
                    }}
                  >
                    {e.title} <span>{datedLabel(e)}</span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="tools">
          <button
            onClick={() => setView((v) => ({ ...v, projection: v.projection === 'globe' ? 'mercator' : 'globe' }))}
            data-testid="projection"
          >
            {view.projection === 'globe' ? 'Flat map' : 'Globe'}
          </button>
          <button onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())}>
            Full screen
          </button>
        </div>
      </header>

      {era === 'geologic' && (
        <div className="era-note" data-testid="era-note">
          {Math.abs(PRESENT - view.t - 200e6) < 25e6
            ? 'Coastlines reconstructed for 200 million years ago (Müller et al. 2019, GPlates). Spike shows one time slice only.'
            : 'No paleogeographic reconstruction loaded for this time in the spike. Modern geography is hidden on purpose.'}
        </div>
      )}
      {era === 'prehistory' && (
        <div className="era-note" data-testid="era-note">
          Modern coastlines shown for orientation. No political borders exist in the sources before about 3400 BCE.
        </div>
      )}
      {era === 'history' && engine && view.t > 1600 && (
        <div className="era-note">Spike events cover 1400 to 1600 only. Borders cover {formatYear(-3400)} to 2024.</div>
      )}

      {era !== 'cosmic' && (
        <Panels
          open={panelsOpen}
          onToggle={() => setPanelsOpen((o) => !o)}
          here={result.here}
          meanwhile={result.meanwhile}
          selected={selected}
          atPlace={atPlace}
          polity={polity}
          onPickHere={(e) => {
            select(e.id);
            if (move && (e.lon < move.bbox[0] || e.lon > move.bbox[2] || e.lat < move.bbox[1] || e.lat > move.bbox[3])) fly([e.lon, e.lat], move.zoom);
          }}
          onPickMeanwhile={(e) => {
            select(e.id);
            fly([e.lon, e.lat], Math.max(4, Math.min(move?.zoom ?? 4, 6)));
          }}
          onClose={() => select(null)}
          onClosePolity={() => setPolity(null)}
        />
      )}

      <Timeline t={view.t} span={view.span} changeYears={changeYears} eventStarts={eventStarts} onTime={setTime} onSpan={setSpan} />
    </div>
  );
}
