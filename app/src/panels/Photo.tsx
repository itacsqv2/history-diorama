import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useI18n } from '../i18n/I18n';
import type { MessageKey, Translate } from '../i18n/catalogue';
import { ExternalLink } from './links';
import { SourceText } from './SourceText';

/**
 * The images of an event or place (#130, #279; design 3.4 Media, 3.11): a hero at 320 px that opens at 960 px in a
 * lightbox, and, when the record has two or more, a small gallery of up to four. Every image is self-hosted WebP with
 * its author, its licence and the Commons file page. The record carries every field or no image (the schema requires
 * the credit fields), and the panel checks them again before it draws anything, so a bad record shows nothing
 * instead of an unlicensed picture or a link to another site:
 *
 * - `file` is `media/<stem>.webp` and `large.file` is `media/<stem>.960.webp`, loaded from the app's own origin
 *   (CSP `img-src 'self'`), never a Commons URL. The stem is the QID for the hero and `<QID>-<n>` for the image at
 *   position `n` of the list (the naming rule in `pipeline/events/photos.py`);
 * - `license` is CC0, public domain, or CC BY or CC BY-SA of any version and port (never NC or ND), the set the
 *   pipeline admits, and `licenseName` and `licenseUrl` are the ones that code has: one table, `licenceFacts`, the
 *   same as the pipeline's `licence()`. A record that names CC BY-SA and links the NC page shows nothing;
 * - `page` is a Commons file page on `commons.wikimedia.org`, `https:`;
 * - the subject is a place or an event whose ID is a bare `wd:Q…` (a `#P571` founding record or a NOAA earthquake
 *   shows its item, never a photo).
 *
 * The author `unknown` (the pipeline's token for an anonymous work) shows as "Author unknown" in the reader's
 * language. A `restrictions` word (Commons' `Restrictions` field) shows a notice under the credit; the file is kept
 * because its licence allows it. A file that fails to load leaves the gallery, so there is no empty box. The author
 * is text from Commons, rendered as React text through `SourceText`.
 *
 * Reading order and keyboard: the hero is a button that opens the lightbox; the strip of thumbnails is one tab stop
 * with the arrow keys (roving focus); the lightbox is a native modal `<dialog>`, so Escape closes it and focus
 * returns to the button that opened it. On a phone the hero and the lightbox swipe sideways.
 */

export interface PhotoFile {
  readonly file: string;
  readonly width: number;
  readonly height: number;
}

export interface PhotoRecord extends PhotoFile {
  readonly author: string;
  readonly license: string;
  readonly licenseName: string;
  readonly licenseUrl: string;
  readonly page: string;
  readonly title: string;
  /** The same image at up to 960 px. Absent in data built before #279. */
  readonly large?: PhotoFile;
  /** The Wikidata property that named the image: P18 photo, P94 coat of arms, P242 locator map. */
  readonly role?: string;
  /** Commons' usage restrictions of the file, lower case, for example `insignia`. */
  readonly restrictions?: readonly string[];
}

const SUBJECT = /^wd:(Q[1-9]\d*)$/;
// The port of a CC BY or CC BY-SA licence: a country code, or IGO. Not NC or ND, which are not ports.
const LICENCE = /^(?:CC-(BY|BY-SA)-([1-4]\.[05])(?:-((?!NC$|ND$)[A-Z]{2}|IGO))?)$/;
const PAGE = /^https:\/\/commons\.wikimedia\.org\/wiki\/File:[^\s\\@]+$/;
type Role = 'p18' | 'p94' | 'p242';
const ROLES: readonly string[] = ['p18', 'p94', 'p242'];
const ROLE_LABEL: Record<Role, MessageKey> = { p18: 'photo.role.p18', p94: 'photo.role.p94', p242: 'photo.role.p242' };
const ROLE_ALT: Record<Role, MessageKey> = { p18: 'photo.alt', p94: 'photo.alt.p94', p242: 'photo.alt.p242' };
const RESTRICTION: Record<string, MessageKey> = {
  insignia: 'photo.restriction.insignia',
  personality: 'photo.restriction.personality',
  trademarked: 'photo.restriction.trademarked',
};
/** The author token the pipeline stores for an anonymous work. */
export const UNKNOWN_AUTHOR = 'unknown';
const THUMB_MAX = 320;
const LARGE_MAX = 960;
const MAX_IMAGES = 4;
/** A Commons restriction word: lower case letters and hyphens, so it is a word and never markup or a sentence. */
const RESTRICTION_WORD = /^[a-z][a-z-]{0,30}$/;
const SWIPE_PX = 40;
/** The thumbnails are named by their button, so the picture itself has an empty alternative text. */
const DECORATIVE = '';
const PREV_GLYPH = '\u2039';
const NEXT_GLYPH = '\u203a';

/** The name and Creative Commons page of an allowed licence code, or null: the table of the pipeline's `licence()`. */
export function licenceFacts(code: string): { name: string; url: string } | null {
  if (code === 'CC0-1.0') return { name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' };
  if (code === 'LicenseRef-PublicDomain') return { name: 'Public domain', url: 'https://creativecommons.org/publicdomain/mark/1.0/' };
  const m = LICENCE.exec(code);
  if (!m) return null;
  const [, kind, version, port] = m;
  return {
    name: `CC ${kind} ${version}${port ? ` ${port}` : ''}`,
    url: `https://creativecommons.org/licenses/${kind.toLowerCase()}/${version}/${port ? `${port.toLowerCase()}/` : ''}`,
  };
}

const size = (n: number, max: number) => Number.isInteger(n) && n > 0 && n <= max;

/** True when `photo`, the image at position `index` of the list (0 is the hero), may be drawn for the subject `id`. */
export function photoAllowed(photo: PhotoRecord, id: string, index = 0): boolean {
  const subject = SUBJECT.exec(id);
  const facts = licenceFacts(photo.license);
  if (subject === null || facts === null) return false;
  const stem = index === 0 ? subject[1] : `${subject[1]}-${index}`;
  const { large, role, restrictions } = photo;
  return (
    photo.file === `media/${stem}.webp` &&
    photo.licenseName === facts.name &&
    photo.licenseUrl === facts.url &&
    PAGE.test(photo.page) &&
    photo.author.trim() !== '' &&
    size(photo.width, THUMB_MAX) &&
    size(photo.height, THUMB_MAX) &&
    (large === undefined || (large.file === `media/${stem}.960.webp` && size(large.width, LARGE_MAX) && size(large.height, LARGE_MAX))) &&
    (role === undefined || ROLES.includes(role)) &&
    (restrictions === undefined || (Array.isArray(restrictions) && restrictions.every((r) => typeof r === 'string' && RESTRICTION_WORD.test(r))))
  );
}

/** An image of the gallery with its place in the record's list, which names its file. */
export interface Shown {
  readonly photo: PhotoRecord;
  readonly index: number;
}

/**
 * The images to draw: `photos` when the record has the list, else `photo` alone; each one that passes `photoAllowed`
 * at its own position, at most four, minus the files that failed to load.
 */
export function shownImages(
  photo: PhotoRecord | undefined,
  photos: readonly PhotoRecord[] | undefined,
  id: string,
  failed: ReadonlySet<string>,
): Shown[] {
  const list = Array.isArray(photos) && photos.length > 1 ? photos : photo ? [photo] : [];
  return list
    .slice(0, MAX_IMAGES)
    .map((p, index) => ({ photo: p, index }))
    .filter(({ photo: p, index }) => photoAllowed(p, id, index) && !failed.has(p.file));
}

function roleOf(photo: PhotoRecord): Role {
  return ROLES.includes(photo.role ?? '') ? (photo.role as Role) : 'p18';
}

/** The role label of an image, or null for the plain photo of a single-image record, which needs none. */
function roleLabel(photo: PhotoRecord, count: number, t: Translate): string | null {
  const role = roleOf(photo);
  return count === 1 && role === 'p18' ? null : t(ROLE_LABEL[role]);
}

/** `name` is the event's, place's or person's name in the reader's language, for the alternative text. */
export function Photo({ photo, photos, name, id }: {
  photo: PhotoRecord | undefined;
  photos?: readonly PhotoRecord[] | undefined;
  name: string | null;
  id: string;
}) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [current, setCurrent] = useState(0);
  const [open, setOpen] = useState(false);
  const shown = shownImages(photo, photos, id, failed);
  if (shown.length === 0) return null;
  return (
    <PhotoGallery
      shown={shown}
      at={Math.min(current, shown.length - 1)}
      name={name}
      open={open}
      onAt={setCurrent}
      onOpen={setOpen}
      onFail={(file) => setFailed((s) => new Set(s).add(file))}
    />
  );
}

/** The gallery with its state passed in, so a test can render each state without a DOM. */
export function PhotoGallery({ shown, at, name, open, onAt, onOpen, onFail }: {
  shown: Shown[];
  at: number;
  name: string | null;
  open: boolean;
  onAt: (i: number) => void;
  onOpen: (open: boolean) => void;
  onFail: (file: string) => void;
}) {
  const { t } = useI18n();
  const many = shown.length > 1;
  const hero = shown[at];
  const label = name ?? hero.photo.title;
  const alt = (p: PhotoRecord, i: number) => {
    const base = t(ROLE_ALT[roleOf(p)], { name: name ?? p.title });
    return many ? t('photo.altOf', { alt: base, n: i + 1, total: shown.length }) : base;
  };
  const swipe = useSwipe(
    many ? () => onAt((at + 1) % shown.length) : undefined,
    many ? () => onAt((at + shown.length - 1) % shown.length) : undefined,
  );
  const tallest = Math.max(...shown.map((s) => s.photo.height));
  return (
    <div
      className="photo-gallery"
      data-testid="photo-gallery"
      role={many ? 'group' : undefined}
      aria-label={many ? t('photo.gallery', { name: label }) : undefined}
    >
      <figure className="event-photo" data-testid="event-photo">
        <button
          type="button"
          className="photo-open"
          data-testid="photo-open"
          aria-label={t('photo.open', { name: label })}
          aria-haspopup="dialog"
          style={many ? { aspectRatio: `${THUMB_MAX} / ${tallest}` } : undefined}
          {...swipe.handlers}
          onClick={() => {
            if (!swipe.wasSwipe()) onOpen(true);
          }}
        >
          <img
            key={hero.photo.file}
            src={`/data/${hero.photo.file}`}
            width={hero.photo.width}
            height={hero.photo.height}
            alt={alt(hero.photo, at)}
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => onFail(hero.photo.file)}
          />
        </button>
        <figcaption data-testid="event-photo-credit">
          <Caption photo={hero.photo} count={shown.length} />
        </figcaption>
      </figure>
      {many && <Strip shown={shown} at={at} onAt={onAt} onFail={onFail} />}
      {open && <Lightbox shown={shown} at={at} name={name} onAt={onAt} onClose={() => onOpen(false)} />}
    </div>
  );
}

/** The role label (when it says something), the credit line and the restriction notice of one image. */
function Caption({ photo, count, large = false }: { photo: PhotoRecord; count: number; large?: boolean }) {
  const { t } = useI18n();
  const role = roleLabel(photo, count, t);
  return (
    <>
      {role && <span className="photo-role" data-testid="photo-role">{role}</span>}
      <span data-testid="photo-author">
        {photo.author === UNKNOWN_AUTHOR ? (
          t('photo.authorUnknown')
        ) : (
          <>
            {t('photo.by')} <SourceText plain={photo.author} />
          </>
        )}
      </span>
      <ExternalLink href={photo.licenseUrl}>{photo.license === 'LicenseRef-PublicDomain' ? t('photo.publicDomain') : photo.licenseName}</ExternalLink>
      <ExternalLink href={photo.page}>{t('photo.commons')}</ExternalLink>
      <Restrictions photo={photo} large={large} />
    </>
  );
}

/** The notice for Commons' restrictions of an image; nothing when it has none. */
function Restrictions({ photo, large }: { photo: PhotoRecord; large: boolean }) {
  const { t } = useI18n();
  const words = photo.restrictions ?? [];
  if (words.length === 0) return null;
  return (
    <span className="photo-restriction" data-testid={large ? 'photo-restriction-large' : 'photo-restriction'}>
      {words.map((w, i) => (
        <span key={i}>{RESTRICTION[w] ? t(RESTRICTION[w]) : t('photo.restriction.other', { what: w })}</span>
      ))}
    </span>
  );
}

/** The thumbnails: one tab stop, arrow keys move between them, Home and End jump to the ends. */
function Strip({ shown, at, onAt, onFail }: { shown: Shown[]; at: number; onAt: (i: number) => void; onFail: (file: string) => void }) {
  const { t } = useI18n();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const n = shown.length;
  const onKey = (e: KeyboardEvent) => {
    const next = { ArrowRight: (at + 1) % n, ArrowDown: (at + 1) % n, ArrowLeft: (at + n - 1) % n, ArrowUp: (at + n - 1) % n, Home: 0, End: n - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onAt(next);
    refs.current[next]?.focus();
  };
  return (
    <ul className="photo-strip" data-testid="photo-strip" onKeyDown={onKey}>
      {shown.map((s, i) => (
        <li key={s.photo.file}>
          <button
            type="button"
            ref={(el) => {
              refs.current[i] = el;
            }}
            className="photo-thumb"
            data-testid="photo-thumb"
            aria-current={i === at ? 'true' : undefined}
            aria-label={t('photo.goto', { n: i + 1, total: n, role: t(ROLE_LABEL[roleOf(s.photo)]) })}
            tabIndex={i === at ? 0 : -1}
            onClick={() => onAt(i)}
          >
            <img
              src={`/data/${s.photo.file}`}
              width={s.photo.width}
              height={s.photo.height}
              alt={DECORATIVE}
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={() => onFail(s.photo.file)}
            />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The 960 px image in a native modal dialog: Escape closes it, focus returns to the opener, arrows and swipes move on. */
function Lightbox({ shown, at, name, onAt, onClose }: { shown: Shown[]; at: number; name: string | null; onAt: (i: number) => void; onClose: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  // A 960 px file that does not load falls back to the image's own file at its own size (the 320 px WebP).
  const [largeFailed, setLargeFailed] = useState<ReadonlySet<string>>(new Set());
  const n = shown.length;
  const many = n > 1;
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);
  // Closing goes through the dialog, so the browser returns focus to the opener before `onClose` unmounts it.
  const close = () => ref.current?.close();
  const prev = () => onAt((at + n - 1) % n);
  const next = () => onAt((at + 1) % n);
  const swipe = useSwipe(many ? next : undefined, many ? prev : undefined);
  const { photo } = shown[at];
  const big = photo.large && !largeFailed.has(photo.large.file) ? photo.large : photo;
  const base = t(ROLE_ALT[roleOf(photo)], { name: name ?? photo.title });
  return (
    <dialog
      ref={ref}
      className="photo-lightbox"
      data-testid="photo-lightbox"
      aria-label={t('photo.lightbox', { name: name ?? photo.title })}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) close(); // a click on the backdrop
      }}
      onKeyDown={(e) => {
        // Escape belongs to the dialog: the browser closes it. It must not reach the panel, which clears the selection on Escape.
        if (e.key === 'Escape') e.stopPropagation();
        if (!many) return;
        if (e.key === 'ArrowRight') next();
        else if (e.key === 'ArrowLeft') prev();
        else return;
        e.preventDefault();
      }}
    >
      {/* The padding is in this wrapper, so a click on it is not a click on the dialog, which closes it as a backdrop click. */}
      <div className="photo-lightbox-inner">
      <div className="photo-lightbox-bar">
        <span className="photo-lightbox-count" aria-live="polite" data-testid="photo-counter">
          {many ? t('photo.counter', { n: at + 1, total: n }) : ''}
        </span>
        <button type="button" className="photo-lightbox-close" data-testid="photo-lightbox-close" onClick={close}>
          {t('photo.close')}
        </button>
      </div>
      <div className="photo-lightbox-stage">
        {many && (
          <button type="button" className="photo-lightbox-step" data-testid="photo-prev" aria-label={t('photo.prev')} onClick={prev}>
            <span aria-hidden>{PREV_GLYPH}</span>
          </button>
        )}
        <div className="photo-lightbox-frame" {...swipe.handlers}>
          <img
            key={big.file}
            src={`/data/${big.file}`}
            width={big.width}
            height={big.height}
            alt={many ? t('photo.altOf', { alt: base, n: at + 1, total: n }) : base}
            decoding="async"
            draggable={false}
            onError={() => {
              if (big !== photo) setLargeFailed((f) => new Set(f).add(big.file));
            }}
          />
        </div>
        {many && (
          <button type="button" className="photo-lightbox-step" data-testid="photo-next" aria-label={t('photo.next')} onClick={next}>
            <span aria-hidden>{NEXT_GLYPH}</span>
          </button>
        )}
      </div>
      <div className="photo-lightbox-caption" data-testid="photo-lightbox-credit">
        <Caption photo={photo} count={n} large />
      </div>
      </div>
    </dialog>
  );
}

/**
 * A sideways swipe, from pointer events (touch, pen or mouse). A drag of at least 40 px that is mostly horizontal
 * calls `onNext` (leftwards) or `onPrev` (rightwards) and swallows the click that follows it, so a swipe does not open
 * the lightbox. Without handlers the element behaves as before. The vertical pan stays with the browser (`touch-action:
 * pan-y` in the stylesheet).
 */
function useSwipe(onNext: (() => void) | undefined, onPrev: (() => void) | undefined) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const handlers = {
    onPointerDown: (e: PointerEvent) => {
      start.current = { x: e.clientX, y: e.clientY };
      swiped.current = false;
    },
    onPointerUp: (e: PointerEvent) => {
      const from = start.current;
      start.current = null;
      if (!from || !onNext || !onPrev) return;
      const dx = e.clientX - from.x;
      const dy = e.clientY - from.y;
      if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < 2 * Math.abs(dy)) return;
      swiped.current = true;
      if (dx < 0) onNext();
      else onPrev();
    },
    onPointerCancel: () => {
      start.current = null;
    },
  };
  return {
    handlers,
    /** True once for the click that ends a swipe. */
    wasSwipe: () => {
      const was = swiped.current;
      swiped.current = false;
      return was;
    },
  };
}
