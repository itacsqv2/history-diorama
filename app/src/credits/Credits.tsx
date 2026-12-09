import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { creditEntries, loadSources, type CreditEntry, type SourceRecord } from './entries';

type Load = { status: 'loading' } | { status: 'error' } | { status: 'ready'; records: SourceRecord[] };

/** Loads `sources.json` while `active`, once per success; `retry` starts a new attempt. */
function useSources(active: boolean): [Load, () => void] {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const ready = load.status === 'ready';
  useEffect(() => {
    if (!active || ready) return;
    let live = true;
    loadSources().then(
      (records) => live && setLoad({ status: 'ready', records }),
      (error: unknown) => {
        console.warn('DIORAMA: sources.json unavailable; the credits list the fonts only.', error);
        if (live) setLoad({ status: 'error' });
      },
    );
    return () => {
      live = false;
    };
  }, [active, ready, attempt]);
  const retry = useCallback(() => {
    setLoad({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);
  return [load, retry];
}

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/**
 * One dataset or font. Names, attributions, notes and citations are source text in English and are
 * never translated (issue #14), so they carry `lang="en"` (WCAG 3.1.2). All of it renders as text.
 */
function Entry({ entry }: { entry: CreditEntry }) {
  const { t } = useI18n();
  return (
    <li className="credit" data-testid={`credit-${entry.id}`}>
      <h4 lang="en">{entry.name}</h4>
      <dl>
        {entry.version && (
          <>
            <dt>{t('credits.version')}</dt>
            <dd lang="en">{entry.version}</dd>
          </>
        )}
        <dt>{t('credits.licence')}</dt>
        <dd lang="en">{entry.licence.url ? <ExternalLink href={entry.licence.url}>{entry.licence.name}</ExternalLink> : entry.licence.name}</dd>
        {entry.url && (
          <>
            <dt>{t('credits.source')}</dt>
            <dd className="credit-url">
              <ExternalLink href={entry.url}>{entry.url}</ExternalLink>
            </dd>
          </>
        )}
        <dt>{t('credits.attribution')}</dt>
        <dd lang="en">{entry.attribution}</dd>
        {entry.modified && (
          <>
            <dt>{t('credits.modified')}</dt>
            <dd lang="en" data-testid="credit-modified">{entry.modified}</dd>
          </>
        )}
        {entry.citation && (
          <>
            <dt>{t('credits.citation')}</dt>
            <dd lang="en" data-testid="credit-citation">{entry.citation}</dd>
          </>
        )}
      </dl>
    </li>
  );
}

interface Props {
  open: boolean;
  onClose: () => void;
}

/**
 * The credits view (issue #14, AC-15): a modal dialog listing every dataset of `sources.json` and every
 * shipped font, with licence, source link, attribution, "modified" note and, when present, citation.
 * The native `<dialog>` keeps focus inside, closes on Escape and returns focus to the opener.
 */
export function Credits({ open, onClose }: Props) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [load, retry] = useSources(open);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const { datasets, fonts } = creditEntries(load.status === 'ready' ? load.records : []);

  return (
    <dialog ref={ref} className="credits" aria-labelledby={titleId} onClose={onClose} data-testid="credits">
      <div className="credits-head">
        <h2 id={titleId}>{t('credits.title')}</h2>
        <button type="button" className="credits-close" onClick={onClose}>
          {t('credits.close')}
        </button>
      </div>
      <p className="credits-intro">{t('credits.intro')}</p>

      <section aria-labelledby={`${titleId}-data`}>
        <h3 id={`${titleId}-data`}>{t('credits.data')}</h3>
        {load.status === 'loading' && <p role="status">{t('credits.loading')}</p>}
        {load.status === 'error' && (
          <div role="alert" className="credits-error">
            <p>{t('credits.error')}</p>
            <button type="button" onClick={retry}>
              {t('credits.retry')}
            </button>
          </div>
        )}
        {datasets.length > 0 && (
          <ul className="credits-list">
            {datasets.map((entry) => (
              <Entry key={entry.id} entry={entry} />
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby={`${titleId}-fonts`}>
        <h3 id={`${titleId}-fonts`}>{t('credits.fonts')}</h3>
        <ul className="credits-list">
          {fonts.map((entry) => (
            <Entry key={entry.id} entry={entry} />
          ))}
        </ul>
      </section>
    </dialog>
  );
}
