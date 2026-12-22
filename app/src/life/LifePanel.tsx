import { PRESENT } from '@diorama/time';
import { Fragment, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { useI18n } from '../i18n/I18n';
import { formatAge } from '../timeline/geologic';
import { firstsIn, stageAt } from './life';
import { collectionUrl, getDrawnIds, subscribeDrawnIds } from './mapPoints';
import { edgeLines, EVENT_TOKEN, groupRow, NAMES_SHOWN, type EdgeLine } from './lifeText';
import { useLife } from './useLife';

const STAGE_TOKEN = '\u0001';
/** One space between the heading's words and the stage's range, as a text node: the stage name sits in its own span. */
const SPACE = ' ';

function Edge({ line, lang }: { line: EdgeLine; lang: string }) {
  const [before, after] = line.text.split(EVENT_TOKEN);
  const name = <span lang={line.event.fallback ? 'en' : lang}>{line.event.name}</span>;
  return (
    <p className="deep-life-edge" data-testid={`life-${line.kind}`}>
      {before}
      {line.event.url ? <a href={line.event.url} target="_blank" rel="noreferrer noopener">{name}</a> : name}
      {after}
    </p>
  );
}

/**
 * The first known fossils of the stage under the date, in the deep-time panel (#247): a heading with the stage, the count,
 * the first five groups as rows (name and rank), a button for the rest, one line of caveat and the extinction events on the
 * stage's edges with their dates. It renders nothing while the file loads and when it failed (the map's notice says so).
 */
export function LifePanel({ t }: { t: number }) {
  const { lang, t: tr } = useI18n();
  const { life, intervals } = useLife();
  const ageMa = (PRESENT - t) / 1e6;
  const stage = useMemo(() => (life ? stageAt(intervals, ageMa) : null), [life, intervals, ageMa]);
  if (!life || !stage) return null;
  const groups = firstsIn(life, stage);
  const edges = edgeLines(life, stage, lang, tr);
  const heading = tr('panel.life.heading', { stage: STAGE_TOKEN }).split(STAGE_TOKEN);
  const range = [formatAge(stage.bAge, lang), formatAge(stage.tAge, lang)].join(' \u2013 ');
  return (
    <div className="deep-life" data-testid="life-block">
      <h3 className="deep-life-heading" data-testid="life-heading">
        {heading[0]}
        <span lang="en">{stage.name}</span>
        {heading[1]}
        {SPACE}
        <span className="deep-age">{range}</span>
      </h3>
      {groups.length === 0 ? (
        <p className="deep-life-empty" data-testid="life-empty">{tr('panel.life.empty')}</p>
      ) : (
        <>
          <p className="deep-numbers">
            <span><b data-testid="life-count">{groups.length}</b> {tr('panel.life.count', { n: groups.length }).replace(/^\d+\s*/, '')}</span>
          </p>
          <Groups key={stage.id} groups={groups} />
          <p className="deep-life-rule" data-testid="life-rule">{tr('panel.life.rule')}</p>
        </>
      )}
      {edges.map((line) => (
        <Fragment key={line.text}>
          <Edge line={line} lang={lang} />
        </Fragment>
      ))}
    </div>
  );
}

function Groups({ groups }: { groups: ReturnType<typeof firstsIn> }) {
  const { lang, t: tr } = useI18n();
  const [open, setOpen] = useState(false);
  const id = useId();
  const drawn = useSyncExternalStore(subscribeDrawnIds, getDrawnIds, getDrawnIds);
  const shown = open ? groups : groups.slice(0, NAMES_SHOWN);
  return (
    <>
      <ul id={id} className={open ? 'deep-life-list deep-life-list-open' : 'deep-life-list'} aria-label={tr('panel.life.names')} data-testid="life-list" tabIndex={open && groups.length > 12 ? 0 : undefined}>
        {shown.map((g) => {
          const row = groupRow(g, tr);
          return (
            <li key={g.id} data-testid="life-row">
              <span lang="la" className="deep-life-name">{row.name}</span>
              <span className="deep-rank">{row.rank}</span>
              {g.place && (
                <span className="deep-life-find" data-testid="life-find">
                  {tr('panel.life.find', { from: formatAge(g.place.rangeMa[0], lang), to: formatAge(g.place.rangeMa[1], lang) })}
                  {drawn.has(g.id) && SPACE + tr('panel.life.marked')}
                  {SPACE}
                  <a href={collectionUrl(g.place.collection)} target="_blank" rel="noreferrer noopener">
                    {tr('map.life.point.link', { id: g.place.collection })}
                  </a>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {groups.length > NAMES_SHOWN && (
        <button type="button" className="deep-life-toggle" aria-expanded={open} aria-controls={id} data-testid="life-toggle" onClick={() => setOpen(!open)}>
          {open ? tr('panel.life.hide') : tr('panel.life.all', { n: groups.length })}
        </button>
      )}
    </>
  );
}
