import type { HistoricalEvent } from '../engine/engine';
import { type Precision, formatYear } from '../engine/time';

/** A date shown no more precisely than its source: "15th century", "1490s", "1498", "20 Sep 1498". */
export function datedLabel(e: HistoricalEvent): string {
  const s = e.interval.start;
  const p: Precision = e.precision;
  if (p === 'century') {
    const c = Math.ceil(Math.floor(s) / 100);
    return c > 0 ? `${ordinal(c)} century` : `${ordinal(1 - c)} century BCE`;
  }
  if (p === 'millennium') {
    const k = Math.ceil(Math.floor(s) / 1000);
    return k > 0 ? `${ordinal(k)} millennium` : `${ordinal(1 - k)} millennium BCE`;
  }
  if (p === 'decade') return `${formatYear(s, 'year')}s`;
  if (p === 'month') return formatYear(s + 0.01, 'month');
  if (p === 'day') return formatYear(s + 0.0005, 'day');
  return formatYear(s, 'year');
}

const PRECISION_NOTE: Partial<Record<Precision, string>> = {
  century: 'dated only to the century in the source',
  decade: 'dated only to the decade in the source',
  millennium: 'dated only to the millennium in the source',
  month: 'dated to the month',
  day: 'dated to the day (pre-1582 dates may follow the Julian calendar)',
  year: 'dated to the year',
};

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

interface ListProps {
  title: string;
  hint: string;
  events: HistoricalEvent[];
  showRegion?: boolean;
  testId: string;
  onPick: (e: HistoricalEvent) => void;
}

function EventList({ title, hint, events, showRegion, testId, onPick }: ListProps) {
  return (
    <section className="panel-section" data-testid={testId}>
      <h2>{title}</h2>
      <p className="panel-hint">{hint}</p>
      {events.length === 0 ? (
        <p className="panel-empty">No recorded events in this window. That is a gap in the data, not proof that nothing happened.</p>
      ) : (
        <ol className="event-list">
          {events.map((e) => (
            <li key={e.id}>
              <button onClick={() => onPick(e)}>
                <span className="ev-title">{e.title}</span>
                <span className="ev-meta">
                  {datedLabel(e)} · {e.domain}
                  {showRegion ? ` · ${e.region}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

interface PanelsProps {
  open: boolean;
  onToggle: () => void;
  here: HistoricalEvent[];
  meanwhile: HistoricalEvent[];
  selected: HistoricalEvent | null;
  atPlace: HistoricalEvent[];
  polity: { name: string; from: number; to: number; wikidata: string } | null;
  onPickHere: (e: HistoricalEvent) => void;
  onPickMeanwhile: (e: HistoricalEvent) => void;
  onClose: () => void;
  onClosePolity: () => void;
}

export function Panels(p: PanelsProps) {
  return (
    <aside className={`panels ${p.open ? 'open' : 'closed'}`} data-testid="panels">
      <button className="panels-toggle" onClick={p.onToggle} aria-expanded={p.open} aria-label="Toggle context panel">
        <span className="tg-wide">{p.open ? '›' : '‹'}</span>
        <span className="tg-narrow">{p.open ? 'Hide context ▾' : 'Here & meanwhile ▴'}</span>
      </button>
      {p.open && (
        <div className="panels-scroll">
          {p.selected && (
            <article className="detail" data-testid="detail">
              <button className="detail-close" onClick={p.onClose} aria-label="Close">
                ×
              </button>
              <p className="detail-kicker">
                {p.selected.domain} · {p.selected.region}
              </p>
              <h1>{p.selected.title}</h1>
              {p.selected.description && <p className="detail-desc">{p.selected.description}</p>}
              <dl>
                <dt>When</dt>
                <dd>
                  {datedLabel(p.selected)} <span className="muted">({PRECISION_NOTE[p.selected.precision] ?? p.selected.precision})</span>
                </dd>
                <dt>Where</dt>
                <dd>
                  {p.selected.lat.toFixed(4)}°, {p.selected.lon.toFixed(4)}°
                </dd>
                <dt>Sources</dt>
                <dd>
                  {p.selected.sources.map((s) => (
                    <a key={s.url} href={s.url} target="_blank" rel="noreferrer noopener">
                      {s.label}
                    </a>
                  ))}
                </dd>
              </dl>
              {p.atPlace.length > 0 && (
                <>
                  <h3>At this place</h3>
                  <ol className="event-list compact" data-testid="at-place">
                    {p.atPlace.map((e) => (
                      <li key={e.id}>
                        <button onClick={() => p.onPickHere(e)}>
                          <span className="ev-title">{e.title}</span>
                          <span className="ev-meta">{datedLabel(e)}</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </article>
          )}
          {p.polity && (
            <article className="detail polity" data-testid="polity">
              <button className="detail-close" onClick={p.onClosePolity} aria-label="Close">
                ×
              </button>
              <p className="detail-kicker">polity · reconstructed border</p>
              <h1>{p.polity.name}</h1>
              <dl>
                <dt>Shape valid</dt>
                <dd>
                  {formatYear(p.polity.from)} – {formatYear(p.polity.to - 1)}
                </dd>
                <dt>Source</dt>
                <dd>
                  <a href="https://github.com/Seshat-Global-History-Databank/cliopatria" target="_blank" rel="noreferrer noopener">
                    Cliopatria, Seshat (CC BY 4.0)
                  </a>
                  {p.polity.wikidata && (
                    <a href={`https://www.wikidata.org/wiki/${p.polity.wikidata}`} target="_blank" rel="noreferrer noopener">
                      Wikidata {p.polity.wikidata}
                    </a>
                  )}
                </dd>
              </dl>
              <p className="muted">Borders are scholarly reconstructions. The source carries no certainty grade, so edges are drawn soft.</p>
            </article>
          )}
          <EventList
            title="What is happening here"
            hint="In the area on screen, around the selected time"
            events={p.here}
            testId="here"
            onPick={p.onPickHere}
          />
          <EventList
            title="Meanwhile, around the world"
            hint="Elsewhere, same time window, balanced across regions"
            events={p.meanwhile}
            showRegion
            testId="meanwhile"
            onPick={p.onPickMeanwhile}
          />
        </div>
      )}
    </aside>
  );
}
