import { useMemo } from 'react';
import { BIG_BANG, EARTH_FORMS, PRESENT, formatYear } from '../engine/time';

/**
 * Renderer for time before Earth exists. No terrestrial coordinates, no map.
 * Facts: age of the universe 13.787 ± 0.020 Gyr (Planck 2018, A&A 641, A6);
 * Earth's age 4.54 ± 0.05 Gyr (Dalrymple 2001, GSL Special Publications 190).
 */
export function CosmicView({ t }: { t: number }) {
  const stars = useMemo(
    () =>
      Array.from({ length: 220 }, (_, i) => {
        // Deterministic pseudo-random field so screenshots are stable.
        const a = Math.sin(i * 12.9898) * 43758.5453;
        const b = Math.sin(i * 78.233) * 12345.6789;
        return { x: (a - Math.floor(a)) * 100, y: (b - Math.floor(b)) * 100, r: ((i * 7) % 10) / 10 };
      }),
    [],
  );
  const sinceBang = t - BIG_BANG;
  const untilEarth = EARTH_FORMS - t;
  return (
    <div className="cosmic" data-testid="cosmic">
      <svg className="cosmic-stars" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        {stars.map((s, i) => (
          <circle key={i} cx={s.x} cy={s.y} r={0.08 + s.r * 0.18} opacity={0.25 + s.r * 0.6} />
        ))}
      </svg>
      <div className="cosmic-text">
        <p className="detail-kicker">Before Earth</p>
        <h1>{formatYear(t)}</h1>
        <p>
          The universe is {fmt(sinceBang)} old. Earth will not form for another {fmt(untilEarth)}, so there is no map to show yet.
        </p>
        <p className="muted">
          Age of the universe: 13.787 ± 0.020 billion years (Planck Collaboration 2018). Earth forms about {formatYear(EARTH_FORMS)}.
          Present = {PRESENT} CE.
        </p>
      </div>
    </div>
  );
}

function fmt(years: number): string {
  if (years >= 1e9) return `${(years / 1e9).toFixed(2)} billion years`;
  if (years >= 1e6) return `${Math.round(years / 1e6)} million years`;
  return `${Math.round(years).toLocaleString('en')} years`;
}
