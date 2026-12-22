import { PRESENT } from '@diorama/time';
import { Fragment, useId, useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n/I18n';
import { Notice } from '../shell/Notice';
import { firstsIn, stageAt } from './life';
import { EVENT_TOKEN, groupLine, lifeLines, NAMES_SHOWN, NAMES_TOKEN, STAGE_TOKEN, type LifeLine } from './lifeText';
import { useLife } from './useLife';

const TOKENS = new RegExp(`[${STAGE_TOKEN}${NAMES_TOKEN}${EVENT_TOKEN}]`);

/** The sentence with the stage name in English, the group names in Latin and the event name in its own language. */
function Sentence({ line, lang }: { line: LifeLine; lang: string }) {
  const parts = line.text.split(new RegExp(`(${TOKENS.source})`));
  const out: ReactNode[] = parts.map((p, i) => {
    if (p === STAGE_TOKEN && line.stage) return <span key={i} lang="en">{line.stage}</span>;
    if (p === NAMES_TOKEN && line.names) return <span key={i} lang="la">{line.names}</span>;
    if (p === EVENT_TOKEN && line.event) {
      const name = <span lang={line.event.fallback ? 'en' : lang}>{line.event.name}</span>;
      return <Fragment key={i}>{line.event.url ? <a href={line.event.url} target="_blank" rel="noreferrer noopener">{name}</a> : name}</Fragment>;
    }
    return <Fragment key={i}>{p}</Fragment>;
  });
  return <p className="paleo-more" data-testid={`life-${line.kind}`}>{out}</p>;
}

function useStage(t: number) {
  const state = useLife();
  const ageMa = (PRESENT - t) / 1e6;
  const stage = useMemo(() => (state.life ? stageAt(state.intervals, ageMa) : null), [state.life, state.intervals, ageMa]);
  return { ...state, stage };
}

/**
 * The lines of the card about the first known fossils of the stage under the date (#247). They go inside the card's live
 * region, after the fossil lines. It renders nothing while the file loads, when it failed (`LifeNotice` says so), or when
 * no group has its first fossil in the stage.
 */
export function LifeLines({ t }: { t: number }) {
  const { lang, t: tr } = useI18n();
  const { life, stage } = useStage(t);
  const lines = useMemo(() => (life && stage ? lifeLines(life, stage, lang, tr) : []), [life, stage, lang, tr]);
  return (
    <>
      {lines.map((line) => (
        <Sentence key={line.text} line={line} lang={lang} />
      ))}
    </>
  );
}

/** The full list of the stage's groups, behind a button. Outside the live region: it is the reader's to open. */
export function LifeList({ t }: { t: number }) {
  const { lang, t: tr } = useI18n();
  const { life, stage } = useStage(t);
  const groups = life && stage ? firstsIn(life, stage) : [];
  if (!life || !stage || groups.length <= NAMES_SHOWN) return null;
  return <LifeListOpen key={stage.id} groups={groups} lang={lang} tr={tr} />;
}

function LifeListOpen({ groups, lang, tr }: { groups: ReturnType<typeof firstsIn>; lang: 'en' | 'it'; tr: ReturnType<typeof useI18n>['t'] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const label = useId();
  return (
    <div className="paleo-more life-list" data-testid="life-list">
      <button type="button" id={label} className="life-list-toggle" aria-expanded={open} aria-controls={id} data-testid="life-list-toggle" onClick={() => setOpen(!open)}>
        {open ? tr('map.life.first.hide') : tr('map.life.first.all', { n: groups.length })}
      </button>
      {open && (
        // The list scrolls, so a keyboard reader must be able to reach it.
        <ul id={id} tabIndex={0} aria-labelledby={label} className="life-list-items" data-testid="life-list-items">
          {groups.map((g) => {
            const line = groupLine(g, lang, tr);
            return (
              <li key={g.id}>
                <span lang="la">{line.name}</span>
                {line.rest}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The notice for a first-appearance file that failed to load, with Retry. Nothing else of the map changes. */
export function LifeNotice({ focusAfter }: { focusAfter?: () => void }) {
  const { t: tr } = useI18n();
  const { failed, retry } = useLife();
  return <Notice text={failed ? tr('map.life.first.failed') : null} retryLabel={tr('map.retry')} onRetry={retry} focusAfter={focusAfter} testId="life-notice" />;
}

