import { useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { ExternalLink } from './links';
import { SourceText } from './SourceText';

/**
 * The photo of an event or place (#130, design 3.4 Media, 3.11): a self-hosted WebP thumbnail of at most 320 px with
 * its author, its licence and the Commons file page. The record carries every field or no photo (the schema requires
 * all of them), and the panel checks them again before it draws anything, so a bad record shows nothing instead of
 * an unlicensed picture or a link to another site:
 *
 * - `file` is `media/<QID>.webp`, loaded from the app's own origin (CSP `img-src 'self'`), never a Commons URL;
 * - `license` is CC0, public domain, or CC BY or CC BY-SA of any version and port (never NC or ND), the set the
 *   pipeline admits, and `licenseName` and `licenseUrl` are the ones that code has: one table, `licenceFacts`, the
 *   same as the pipeline's `licence()`. A record that names CC BY-SA and links the NC page shows nothing;
 * - `page` is a Commons file page on `commons.wikimedia.org`, `https:`;
 * - the subject is a place or an event whose ID is a bare `wd:Q…` (a `#P571` founding record or a NOAA earthquake
 *   shows its item, never a photo), and `file` is that item's `media/Q….webp`.
 *
 * A file that fails to load removes the figure, so there is no empty box. The author is text from Commons,
 * rendered as React text through `SourceText`.
 */

export interface PhotoRecord {
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly author: string;
  readonly license: string;
  readonly licenseName: string;
  readonly licenseUrl: string;
  readonly page: string;
  readonly title: string;
}

const SUBJECT = /^wd:(Q[1-9]\d*)$/;
// The port of a CC BY or CC BY-SA licence: a country code, or IGO. Not NC or ND, which are not ports.
const LICENCE = /^(?:CC-(BY|BY-SA)-([1-4]\.[05])(?:-((?!NC$|ND$)[A-Z]{2}|IGO))?)$/;
const PAGE = /^https:\/\/commons\.wikimedia\.org\/wiki\/File:[^\s\\@]+$/;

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

/** True when a photo record may be drawn for the subject `id` (an event or a place). */
export function photoAllowed(photo: PhotoRecord, id: string): boolean {
  const subject = SUBJECT.exec(id);
  const facts = licenceFacts(photo.license);
  return (
    subject !== null &&
    photo.file === `media/${subject[1]}.webp` &&
    facts !== null &&
    photo.licenseName === facts.name &&
    photo.licenseUrl === facts.url &&
    PAGE.test(photo.page) &&
    photo.author.trim() !== '' &&
    Number.isInteger(photo.width) && photo.width > 0 && photo.width <= 320 &&
    Number.isInteger(photo.height) && photo.height > 0 && photo.height <= 320
  );
}

/** `name` is the event's or place's name in the reader's language, for the alternative text. */
export function Photo({ photo, name, id }: { photo: PhotoRecord | undefined; name: string | null; id: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  return <PhotoFigure photo={photo} name={name} id={id} failed={failed} onFail={setFailed} />;
}

/** The figure itself, with the file that failed to load passed in, so a test can drive `onError` without a DOM. */
export function PhotoFigure({ photo, name, id, failed, onFail }: {
  photo: PhotoRecord | undefined;
  name: string | null;
  id: string;
  failed: string | null;
  onFail: (file: string) => void;
}) {
  const { t } = useI18n();
  if (!photo || !photoAllowed(photo, id) || failed === photo.file) return null;
  return (
    <figure className="event-photo" data-testid="event-photo">
      <img
        src={`/data/${photo.file}`}
        width={photo.width}
        height={photo.height}
        alt={t('photo.alt', { name: name ?? photo.title })}
        loading="lazy"
        decoding="async"
        onError={() => onFail(photo.file)}
      />
      <figcaption data-testid="event-photo-credit">
        <span>
          {t('photo.by')} <SourceText plain={photo.author} />
        </span>
        <ExternalLink href={photo.licenseUrl}>{photo.licenseName}</ExternalLink>
        <ExternalLink href={photo.page}>{t('photo.commons')}</ExternalLink>
      </figcaption>
    </figure>
  );
}
