import { useId, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { LanguageSwitch } from './LanguageSwitch';

/**
 * The page frame (design 2, 3.8): a full-screen map area, a floating top bar, the side panel
 * (a bottom sheet on phones) and the timeline area. The map, timeline and panel content
 * arrive with later tasks; this component only lays out and labels the regions.
 */
export function Shell() {
  const { t } = useI18n();
  const [sheetOpen, setSheetOpen] = useState(false);
  const bodyId = useId();

  return (
    <div className="app">
      <main className="map" aria-label={t('map.label')} data-testid="map-area" />

      <header className="topbar">
        <div className="wordmark">
          <h1>{t('app.name')}</h1>
          <p>{t('app.tagline')}</p>
        </div>
        <LanguageSwitch />
      </header>

      <aside className={sheetOpen ? 'panel open' : 'panel'} aria-label={t('panel.handle')} data-testid="panel">
        <button
          type="button"
          className="panel-handle"
          aria-expanded={sheetOpen}
          aria-controls={bodyId}
          onClick={() => setSheetOpen((open) => !open)}
        >
          {t('panel.handle')}
        </button>
        <div className="panel-body" id={bodyId}>
          <section className="panel-section">
            <h2>{t('panel.here')}</h2>
          </section>
          <section className="panel-section">
            <h2>{t('panel.meanwhile')}</h2>
          </section>
        </div>
      </aside>

      <section className="timeline" aria-label={t('timeline.label')} data-testid="timeline-area" />
    </div>
  );
}
