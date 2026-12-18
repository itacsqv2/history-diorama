import { useCallback, useEffect, useRef, useState } from 'react';
import { format } from '@diorama/time';
import { useI18n } from '../i18n/I18n';
import { Notice } from '../shell/Notice';
import { displayPrecision } from '../timeline/scale';
import { ageAt, durationText, imageAt, IMAGE_ROOT, licenceLabel, loadEpochs, passed, phaseText, type Epochs } from './epochs';

const SPACE = ' ';
const SEP = ' · ';

export interface CosmosViewProps {
  t: number;
  span: number;
  /** Opens the credits dialog, which lists the Planck source and the picture. */
  onSources(): void;
}

/**
 * The cosmological view (#198, PRD-DTM-01, AC-13): from the Big Bang to the formation of Earth there is no map, so
 * the map area shows a dark scene that says how old the universe is, that Earth has not formed, the epochs of the
 * early universe from the Planck 2018 table, and one picture with its CC BY credit. It reads `cosmos/epochs.json`
 * when it first shows and asks for the picture only from the date of the picture's epoch on. It needs no WebGL.
 *
 * The live region holds the text that holds across the range and the phase, which change only when the date crosses
 * an epoch, so a scrub announces nothing between epochs. The reader's own date and the age at that date change on every
 * step and stay outside it, as in the paleogeography card.
 */
export default function CosmosView({ t, span, onSources }: CosmosViewProps) {
  const { t: tr, lang, has } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  const [epochs, setEpochs] = useState<Epochs | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    let live = true;
    loadEpochs(has).then(
      (e) => {
        if (!live) return;
        setEpochs(e);
        setFailed(false);
      },
      (error: unknown) => {
        console.error('DIORAMA: the cosmology table could not load.', error);
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [attempt, has]);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);

  const image = imageAt(epochs, t);
  const done = epochs ? passed(epochs.rows, t) : 0;
  return (
    <section className="cosmos" aria-label={tr('cosmos.label')} data-testid="cosmos">
      <div className="cosmos-body">
        <div className="cosmos-head">
          <h2 ref={heading} tabIndex={-1} data-testid="cosmos-date">{format(t, displayPrecision(span), lang)}</h2>
          <button type="button" className="cosmos-sources" data-testid="cosmos-sources" onClick={onSources}>
            {tr('cosmos.sources')}
          </button>
        </div>
        <div role="status" aria-live="polite" className="cosmos-live" data-testid="cosmos-live">
          <p>{tr('cosmos.statement')}</p>
          {epochs && <p>{phaseText(epochs.rows, t, tr)}</p>}
        </div>
        {epochs && (
          <p data-testid="cosmos-age">
            {tr('cosmos.age', { age: durationText(ageAt(epochs, t), lang, tr), now: durationText(epochs.ageOfUniverseYears, lang, tr) })}
          </p>
        )}
        <Notice text={failed ? tr('cosmos.error') : null} retryLabel={tr('map.retry')} onRetry={retry} focusAfter={() => heading.current?.focus()} testId="cosmos-notice" />
        {epochs && (
          <ol className="cosmos-epochs" data-testid="cosmos-epochs">
            {epochs.rows.map((row, i) => (
              <li key={row.id} data-passed={i < done}>
                <span className="cosmos-epoch-name">{tr(row.labelKey)}</span>
                <span>
                  {row.ageAfterBigBangYears === 0
                    ? tr('cosmos.origin')
                    : tr('cosmos.after', { age: durationText(row.ageAfterBigBangYears, lang, tr) })}
                  {row.derived && ` ${tr('cosmos.derived')}`}
                </span>
                <span className="cosmos-epoch-state">{i < done ? tr('cosmos.passed') : tr('cosmos.notYet')}</span>
              </li>
            ))}
          </ol>
        )}
        {image && !imageFailed && (
          <figure className="cosmos-figure" data-testid="cosmos-figure">
            <img src={`${IMAGE_ROOT}${image.file}`} width={image.width} height={image.height} alt={tr(image.altKey)} onError={() => setImageFailed(true)} />
            <figcaption>
              <p>{tr(image.captionKey)}</p>
              <p data-testid="cosmos-credit">
                {tr('cosmos.imageCredit', { attribution: image.attribution })}{SPACE}
                <a href={image.licenseUrl} target="_blank" rel="noopener noreferrer">{licenceLabel(image.license)}</a>{SEP}
                <a href={image.sourceUrl} target="_blank" rel="noopener noreferrer">{tr('cosmos.source')}</a>
              </p>
              {image.changes.map((key) => (
                <p key={key}>{tr(key)}</p>
              ))}
            </figcaption>
          </figure>
        )}
      </div>
    </section>
  );
}
