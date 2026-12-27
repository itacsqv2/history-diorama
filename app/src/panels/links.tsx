import { useEffect, useState, type ReactNode } from 'react';
import { loadSources, safeUrl, type SourceRecord } from '../credits/entries';

/**
 * Links and source records the panels share (#13, #57, design 3.11). A link never takes its URL from
 * data unchecked: it is either an `https:` URL with a host (`safeUrl`), or the Wikidata page of a QID
 * that matched `^Q[1-9]\d*$`. Every external link opens in a new tab with `rel="noopener noreferrer"`.
 */

/** A link to another site. `href` must already be checked (`safeUrl`, `wikidataItemUrl`). */
export function ExternalLink({ href, children, lang }: { href: string; children: ReactNode; lang?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" lang={lang}>
      {children}
    </a>
  );
}

/** A link when `url` is `https:` with a host; otherwise its children as text, with no link. */
export function SafeLink({ url, children, lang }: { url: unknown; children: ReactNode; lang?: string }) {
  const href = safeUrl(url);
  return href ? <ExternalLink href={href} lang={lang}>{children}</ExternalLink> : <span lang={lang}>{children}</span>;
}

/** The Wikidata page of a bare QID such as a `src:wikidata` locator, always `https:`; null for anything else. */
export function wikidataItemUrl(qid: string): string | null {
  return /^Q[1-9]\d*$/.test(qid) ? `https://www.wikidata.org/wiki/${qid}` : null;
}

/** The page of a voyage in the Dutch-Asiatic Shipping register, from a flow's `ref` (`das:` and the register's id); null for anything else. */
export function dasVoyageUrl(ref: string): string | null {
  return /^das:[1-9]\d*$/.test(ref) ? `https://resources.huygens.knaw.nl/das/detailVoyage/${ref.slice(4)}` : null;
}

/** `sources.json`, once per page; a failed load is tried again by the next panel that asks. */
let sources: Promise<SourceRecord[]> | null = null;
function sourcesOnce(): Promise<SourceRecord[]> {
  sources ??= loadSources().catch((error: unknown) => {
    sources = null;
    throw error;
  });
  return sources;
}

/**
 * The source records, or null while they load and when `sources.json` failed: the panel then shows the
 * source keys as text. Nothing loads while `wanted` is false.
 */
export function useSources(wanted: boolean): SourceRecord[] | null {
  const [records, setRecords] = useState<SourceRecord[] | null>(null);
  useEffect(() => {
    if (!wanted || records) return;
    let live = true;
    sourcesOnce().then(
      (r) => live && setRecords(r),
      (error: unknown) => console.warn('DIORAMA: sources.json unavailable; the panel shows the source keys only.', error),
    );
    return () => {
      live = false;
    };
  }, [wanted, records]);
  return wanted ? records : null;
}
