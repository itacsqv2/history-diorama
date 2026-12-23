import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { LANGS } from '../state/lang';
import { prefersReducedMotion } from '../state/motion';
import { GUIDE_BASE } from './guide';

/**
 * The video guide in a modal dialog, from its own lazy chunk (`GuideHost`). The native `<dialog>` keeps focus inside, closes on
 * Escape and on the close button; `onClose` then unmounts it. The video loads nothing until this mounts (`preload="metadata"`),
 * plays at once unless the reader asks for reduced motion, and shows the captions of the interface language. It has no sound.
 */
export default function GuideDialog({ onClose }: { onClose(): void }) {
  const { t, lang } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [failed, setFailed] = useState(false);
  // Read once: a setting changed while the video plays does not restart or stop it.
  const [autoPlay] = useState(() => !prefersReducedMotion());

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog ref={ref} className="credits guide" aria-labelledby={titleId} onClose={onClose} data-testid="guide">
      <div className="credits-head">
        <h2 id={titleId}>{t('guide.title')}</h2>
        <button type="button" className="credits-close" data-testid="guide-close" onClick={() => ref.current?.close()}>
          {t('guide.close')}
        </button>
      </div>
      <p className="credits-intro">{t('guide.intro')}</p>
      <video
        className="guide-video"
        controls
        autoPlay={autoPlay}
        muted
        playsInline
        preload="metadata"
        width={1440}
        height={900}
        poster={`${GUIDE_BASE}poster.webp`}
        data-testid="guide-video"
      >
        <source src={`${GUIDE_BASE}guide.webm`} type="video/webm" onError={() => setFailed(true)} />
        {LANGS.map((code) => (
          <track key={code} kind="captions" srcLang={code} label={t(`lang.${code}`)} src={`${GUIDE_BASE}guide.${code}.vtt`} default={code === lang} />
        ))}
      </video>
      {failed && (
        <p role="alert" className="credits-note" data-testid="guide-video-failed">
          {t('guide.videoFailed')}
        </p>
      )}
    </dialog>
  );
}
