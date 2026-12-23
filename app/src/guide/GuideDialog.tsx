import { useCallback, useEffect, useId, useRef, useState } from 'react';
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

  // A failed source fires `error` on the <source>, not on the video. React may yield between building the video and attaching
  // this ref, and the source can fail in that gap, so one task later the video's network state is checked too. Not sooner: a
  // freshly inserted source sets NETWORK_NO_SOURCE until the browser reaches a stable state and starts loading; after that,
  // NETWORK_NO_SOURCE means every source failed.
  const watchSource = useCallback((s: HTMLSourceElement | null) => {
    if (!s) return;
    const fail = () => setFailed(true);
    s.addEventListener('error', fail);
    const late = setTimeout(() => {
      const video = s.parentElement;
      if (video instanceof HTMLMediaElement && video.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) fail();
    });
    return () => {
      clearTimeout(late);
      s.removeEventListener('error', fail);
    };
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
        <source ref={watchSource} src={`${GUIDE_BASE}guide.webm`} type="video/webm" />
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
