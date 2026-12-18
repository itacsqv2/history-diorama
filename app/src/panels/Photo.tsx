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
 * - `license` is CC0, public domain, or CC BY or CC BY-SA of any version and port, the set the pipeline admits;
 * - `page` is a Commons file page and `licenseUrl` a Creative Commons page, both `https:`.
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

const FILE = /^media\/Q[1-9]\d*\.webp$/;
const LICENCE = /^(?:CC0-1\.0|LicenseRef-PublicDomain|CC-BY(?:-SA)?-[1-4]\.[05](?:-[A-Z]{2,4})?)$/;
const PAGE = /^https:\/\/commons\.wikimedia\.org\/wiki\/File:\S+$/;
const LICENCE_PAGE = /^https:\/\/creativecommons\.org\/\S+$/;

/** True when a photo record may be drawn. */
export function photoAllowed(photo: PhotoRecord): boolean {
  return (
    FILE.test(photo.file) &&
    LICENCE.test(photo.license) &&
    PAGE.test(photo.page) &&
    LICENCE_PAGE.test(photo.licenseUrl) &&
    photo.author.trim() !== '' &&
    Number.isInteger(photo.width) && photo.width > 0 && photo.width <= 320 &&
    Number.isInteger(photo.height) && photo.height > 0 && photo.height <= 320
  );
}

/** `name` is the event's or place's name in the reader's language, for the alternative text. */
export function Photo({ photo, name }: { photo: PhotoRecord | undefined; name: string | null }) {
  const { t } = useI18n();
  const [failed, setFailed] = useState<string | null>(null);
  if (!photo || !photoAllowed(photo) || failed === photo.file) return null;
  return (
    <figure className="event-photo" data-testid="event-photo">
      <img
        src={`/data/${photo.file}`}
        width={photo.width}
        height={photo.height}
        alt={t('photo.alt', { name: name ?? photo.title })}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(photo.file)}
      />
      <figcaption data-testid="event-photo-credit">
        <span>
          {t('photo.by')} <SourceText plain={photo.author} />
        </span>
        <span aria-hidden="true"> · </span>
        <ExternalLink href={photo.licenseUrl}>{photo.licenseName}</ExternalLink>
        <span aria-hidden="true"> · </span>
        <ExternalLink href={photo.page}>{t('photo.commons')}</ExternalLink>
      </figcaption>
    </figure>
  );
}
