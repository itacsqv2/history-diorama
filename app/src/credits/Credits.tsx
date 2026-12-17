import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { creditEntries, loadSources, SOFTWARE_NOTICES_URL, type CreditEntry, type SourceRecord } from './entries';

type Load = { status: 'loading' } | { status: 'error' } | { status: 'ready'; records: SourceRecord[] };

/**
 * Loads `sources.json` when the view mounts. The view mounts on each opening, so reopening it after
 * an error starts again from `loading`; `retry` starts a new attempt while it is open.
 */
function useSources(): [Load, () => void] {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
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
  }, [attempt]);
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
 * One dataset, curated signal or font. Names, attributions, legacy `modified` notes and citations are source
 * text in English and are never translated (issue #14), so they carry `lang="en"` (WCAG 3.1.2). DIORAMA's own
 * changes (issue #34) and what it uses the entry for (issue #157) are codes, shown in the interface language.
 * All of it renders as text.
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
        {entry.attribution && (
          <>
            <dt>{t('credits.attribution')}</dt>
            <dd lang="en">{entry.attribution}</dd>
          </>
        )}
        {entry.via && (
          <>
            <dt>{t('credits.via')}</dt>
            <dd lang="en">{entry.via}</dd>
          </>
        )}
        {entry.how && (
          <>
            <dt>{t('credits.how')}</dt>
            <dd data-testid="credit-how">{t(entry.how)}</dd>
          </>
        )}
        {entry.uses && (
          <>
            <dt>{t('credits.uses')}</dt>
            <dd data-testid="credit-uses">
              <ul className="credit-changes">
                {entry.uses.map((key) => (
                  <li key={key} data-use={key}>
                    {t(key)}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {entry.changes && (
          <>
            <dt>{t('credits.modified')}</dt>
            <dd data-testid="credit-changes">
              <ul className="credit-changes">
                {entry.changes.map((code) => (
                  <li key={code} data-change={code}>
                    {t(`credits.change.${code}`)}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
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

/**
 * The credits view (issue #14, AC-15): a modal dialog listing every dataset of `sources.json` with what DIORAMA
 * uses it for (#157), the curated lists that raise an event's rank (#157), and every shipped font, with licence,
 * source link, attribution, what DIORAMA changed and, when present, citation.
 * It ends with a link to the licences of the third-party software in the build (issue #38).
 * The shell mounts it while it is open, so each opening starts fresh. The native `<dialog>` keeps focus inside,
 * closes on Escape and returns focus to the opener; `onClose` then unmounts it.
 */
export function Credits({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [load, retry] = useSources();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const { datasets, signals, fonts } = creditEntries(load.status === 'ready' ? load.records : []);

  return (
    <dialog ref={ref} className="credits" aria-labelledby={titleId} onClose={onClose} data-testid="credits">
      <div className="credits-head">
        <h2 id={titleId}>{t('credits.title')}</h2>
        <button type="button" className="credits-close" onClick={() => ref.current?.close()}>
          {t('credits.close')}
        </button>
      </div>
      <p className="credits-intro">{t('credits.intro')}</p>
      <p className="credits-note" data-testid="credits-privacy">{t('credits.privacy')}</p>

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

      <section aria-labelledby={`${titleId}-signals`} data-testid="credits-signals">
        <h3 id={`${titleId}-signals`}>{t('credits.signals')}</h3>
        <p className="credits-note">{t('credits.signalsIntro')}</p>
        <ul className="credits-list">
          {signals.map((entry) => (
            <Entry key={entry.id} entry={entry} />
          ))}
        </ul>
      </section>

      <section aria-labelledby={`${titleId}-fonts`}>
        <h3 id={`${titleId}-fonts`}>{t('credits.fonts')}</h3>
        <ul className="credits-list">
          {fonts.map((entry) => (
            <Entry key={entry.id} entry={entry} />
          ))}
        </ul>
      </section>

      <section aria-labelledby={`${titleId}-software`}>
        <h3 id={`${titleId}-software`}>{t('credits.software')}</h3>
        <p className="credits-software">{t('credits.softwareIntro')}</p>
        <p className="credits-software">
          <a href={SOFTWARE_NOTICES_URL} target="_blank" rel="noopener noreferrer" data-testid="credits-software-link">
            {t('credits.softwareLink')}
          </a>
        </p>
      </section>
    </dialog>
  );
}
