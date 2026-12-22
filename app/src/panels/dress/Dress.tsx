import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Region } from '@diorama/schema';
import { useI18n } from '../../i18n/I18n';
import type { MessageKey } from '../../i18n/catalogue';
import { ExternalLink } from '../links';
import { SourceText } from '../SourceText';
import { dressFile, shardFor, watchDress, type Loaded } from './load';
import { dressEra, thumbSize, type DressCertainty, type DressItem, type DressShard } from './shard';

/**
 * "How people dressed" (#280, design "How they dressed"): pictures of real clothing, textiles and jewellery from the
 * Met and Cleveland open collections, for the region under the map centre and the era of the date. It shows only when that
 * cell has a shard (3 or more objects); there is no empty state, no apology and no filler, because an absent section
 * says "we have nothing" and the coverage report says where.
 *
 * - The shard of the cell loads when the section mounts; the 240 px thumbnails load lazily, as they scroll into view, with
 *   their width and height set so the grid does not jump. The 960 px picture loads only when it opens.
 * - Each tile carries a badge with a word, never colour or icon alone: artefact (an object of the period),
 *   depiction (a painting, print or sculpture of people; its date is the artwork's) or reconstruction (a modern copy).
 * - A tile opens the lightbox: a native modal `<dialog>`, so Escape closes it and the browser returns focus to the tile.
 *   It shows the picture, the title, the date, the maker if the museum names one, the museum, the licence and the link to
 *   the museum's page. Arrow keys and two buttons move to the next picture.
 */

/** The marks on the two step buttons: symbols, read by no screen reader (the buttons have their own names). */
const PREV = '\u2039';
const NEXT = '\u203a';

const BADGE_KEYS: Record<DressCertainty, { word: MessageKey; note: MessageKey }> = {
  artefact: { word: 'dress.badge.artefact', note: 'dress.note.artefact' },
  depiction: { word: 'dress.badge.depiction', note: 'dress.note.depiction' },
  reconstruction: { word: 'dress.badge.reconstruction', note: 'dress.note.reconstruction' },
};

/** A small mark before the word: a solid square (an object), a framed picture (a depiction), a dashed square (a copy). */
function BadgeIcon({ certainty }: { certainty: DressCertainty }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      {certainty === 'artefact' && <rect x="1.5" y="1.5" width="9" height="9" fill="currentColor" />}
      {certainty === 'depiction' && (
        <>
          <rect x="1" y="1" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="6" cy="4.6" r="1.4" fill="currentColor" />
          <path d="M3 10c.4-2 1.6-3 3-3s2.6 1 3 3" fill="currentColor" />
        </>
      )}
      {certainty === 'reconstruction' && <rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="2.5 1.5" />}
    </svg>
  );
}

function Badge({ certainty }: { certainty: DressCertainty }) {
  const { t } = useI18n();
  return (
    <span className={`dress-badge dress-badge-${certainty}`} data-testid="dress-badge" data-certainty={certainty}>
      <BadgeIcon certainty={certainty} />
      {t(BADGE_KEYS[certainty].word)}
    </span>
  );
}

/** The shard of the cell for `region` and the year, once loaded; null while it loads and when the cell has none. */
export function useDress(region: Region, year: number): DressShard | null {
  const era = dressEra(year);
  const key = `${region}-${era}`;
  // The shard comes with the cell it is for, so a stale one never shows beside a new cell while the next loads.
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => watchDress(region, era, setLoaded, (error) => console.warn('DIORAMA: the clothing shard could not load; the section stays away.', error)), [region, era]);
  return shardFor(loaded, key);
}

export function Dress({ region, year }: { region: Region; year: number }) {
  const shard = useDress(region, year);
  return shard ? <DressView shard={shard} /> : null;
}

/** The section for a loaded shard: split from `Dress` so a test can render it without a fetch. */
export function DressView({ shard }: { shard: DressShard }) {
  const { lang, t } = useI18n();
  // A thumbnail that fails to load is removed, so there is no empty box; the rest stay.
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const items = shard.items.filter((i) => !failed.has(i.id));
  const [asked, setOpen] = useState<string | null>(null);
  // An open picture whose item has left the grid (its thumbnail failed) is closed: nothing is derived from a missing item.
  const open = items.some((i) => i.id === asked) ? asked : null;
  const at = items.findIndex((i) => i.id === open);
  const tiles = useRef(new Map<string, HTMLButtonElement>());
  const heading = useRef<HTMLHeadingElement>(null);
  const was = useRef<string | null>(null);
  // When the dialog goes, focus returns to the tile of the picture it showed last (after arrow keys, not the first one opened), or
  // to the section's heading when that tile is gone.
  useEffect(() => {
    if (open !== null) {
      was.current = open;
      return;
    }
    const id = was.current;
    was.current = null;
    if (id === null) return;
    const tile = tiles.current.get(id);
    (tile?.isConnected ? tile : heading.current)?.focus();
  }, [open]);
  const n = new Intl.NumberFormat(lang);
  if (items.length === 0) return null;
  return (
    <section className="panel-section dress" aria-labelledby="dress-heading" data-testid="dress">
      <h2 ref={heading} id="dress-heading" tabIndex={-1} data-testid="panel-dress">{t('dress.heading')}</h2>
      <p className="list-area" data-testid="dress-area">
        {t('dress.area', { region: t(`region.${shard.region}` as MessageKey), era: t(`dress.era.${shard.era}` as MessageKey) })}
      </p>
      <ul className="dress-grid" aria-label={t('dress.list')} data-testid="dress-grid">
        {items.map((item) => {
          const thumb = thumbSize(item.width, item.height);
          return (
            <li key={item.id} data-testid="dress-item" data-id={item.id}>
              <button
                type="button"
                className="dress-tile"
                aria-haspopup="dialog"
                data-testid="dress-open"
                ref={(el) => {
                  if (el) tiles.current.set(item.id, el);
                  else tiles.current.delete(item.id);
                }}
                onClick={() => setOpen(item.id)}
              >
                <img
                  src={dressFile(item.thumb)}
                  alt={item.title}
                  width={thumb.width}
                  height={thumb.height}
                  loading="lazy"
                  decoding="async"
                  onError={() => setFailed((f) => new Set(f).add(item.id))}
                />
                <Badge certainty={item.certainty} />
              </button>
              <p className="dress-caption">
                <span className="dress-title" data-testid="dress-title">{item.title}</span>
                <SourceText plain={item.date} className="dress-date" testId="dress-date" />
              </p>
            </li>
          );
        })}
      </ul>
      <p className="panel-note dress-count" data-testid="dress-count">
        {t('dress.count', { shown: n.format(items.length), eligible: n.format(shard.eligible) })}
      </p>
      {at >= 0 && <Lightbox items={items} at={at} onAt={(i) => setOpen(items[i]!.id)} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** One line of the lightbox's facts: a label and its value. */
function Fact({ name, id, children }: { name: string; id: string; children: ReactNode }) {
  return (
    <div className="dress-fact" data-testid={`dress-${id}`}>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The 960 px picture and the item's facts in a native modal dialog. */
export function Lightbox({ items, at, onAt, onClose }: { items: readonly DressItem[]; at: number; onAt(i: number): void; onClose(): void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [broken, setBroken] = useState<string | null>(null);
  const item = items[at]!;
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);
  const step = (by: number) => onAt((at + by + items.length) % items.length);
  return (
    <dialog
      ref={ref}
      className="dress-lightbox"
      data-testid="dress-lightbox"
      aria-labelledby={titleId}
      onCancel={(e) => {
        // The browser would close the dialog on Escape; React unmounts it instead, and focus goes back to the tile.
        e.preventDefault();
        onClose();
      }}
      onKeyDown={(e) => {
        // Escape and the arrows belong to the dialog: they must not reach the panel, which clears its selection on Escape.
        if (e.key === 'Escape') e.stopPropagation();
        else if (e.key === 'ArrowLeft') {
          e.stopPropagation();
          step(-1);
        } else if (e.key === 'ArrowRight') {
          e.stopPropagation();
          step(1);
        }
      }}
    >
      <div className="dress-lightbox-bar">
        <span className="dress-lightbox-count" aria-live="polite" data-testid="dress-counter">{t('dress.counter', { n: at + 1, total: items.length })}</span>
        <button type="button" className="dress-lightbox-button" data-testid="dress-close" onClick={onClose}>{t('dress.close')}</button>
      </div>
      <div className="dress-lightbox-stage">
        {items.length > 1 && <button type="button" className="dress-lightbox-button dress-lightbox-step" data-testid="dress-prev" aria-label={t('dress.prev')} onClick={() => step(-1)}>{PREV}</button>}
        <div className="dress-lightbox-frame">
          {broken === item.id ? (
            <p className="panel-note" data-testid="dress-image-failed">{t('dress.imageFailed')}</p>
          ) : (
            <img key={item.id} src={dressFile(item.image)} alt={item.title} width={item.width} height={item.height} data-testid="dress-image" onError={() => setBroken(item.id)} />
          )}
        </div>
        {items.length > 1 && <button type="button" className="dress-lightbox-button dress-lightbox-step" data-testid="dress-next" aria-label={t('dress.next')} onClick={() => step(1)}>{NEXT}</button>}
      </div>
      <h3 id={titleId} className="dress-lightbox-title" data-testid="dress-lightbox-title">{item.title}</h3>
      <p className="dress-lightbox-note"><Badge certainty={item.certainty} /> {t(BADGE_KEYS[item.certainty].note)}</p>
      <dl className="dress-facts">
        <Fact name={t('dress.date')} id="fact-date"><SourceText plain={item.date} /></Fact>
        {item.maker !== null && <Fact name={t('dress.maker')} id="fact-maker">{item.maker}</Fact>}
        <Fact name={t('dress.museum')} id="fact-museum">{item.museum}</Fact>
        <Fact name={t('dress.licence')} id="fact-licence"><ExternalLink href={item.licenseUrl}>{item.licenseName}</ExternalLink></Fact>
      </dl>
      <p className="dress-lightbox-link"><ExternalLink href={item.objectUrl}>{t('dress.museumPage')}</ExternalLink></p>
    </dialog>
  );
}
