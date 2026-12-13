import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { format, parse, type Lang } from '@diorama/time';
import { pickLabel } from '@diorama/schema/labels';
import type { MessageKey, Translate } from '../i18n/catalogue';
import { useI18n } from '../i18n/I18n';
import { eventWhen } from '../panels/event/format';
import { SourceText } from '../panels/SourceText';
import { Notice } from '../shell/Notice';
import type { SearchClient, SearchView } from './client';
import type { SearchRecord, SearchResult } from './match';
import { kindOf, type SearchKind } from './pick';
import { onBoxKey } from './popup';

/**
 * The search box in the top bar (#155, PRD-SRC-01, SRC-02, design 3.8): an ARIA combobox with a listbox of
 * results. This file is in the initial JS; the client, `@diorama/schema`'s folding and the worker load
 * with `import()` on the first typed text, and a bucket loads only when its first letter is typed.
 *
 * A query the date parser reads ("1556", "44 a.C.") lists "Go to <date>" first, and the names from the
 * index follow it: the parser never takes the query away from the index (design 3.8). On a phone the
 * field is behind a Search button and opens over the top bar (`expanded`).
 */

const KIND_KEYS: Record<SearchKind, MessageKey> = {
  event: 'search.kind.event',
  entity: 'search.kind.polity',
  place: 'search.kind.place',
  person: 'search.kind.person',
};

/** The close glyph of the phone's field: a sign, not a word; its name is `search.close`. */
const CLOSE_GLYPH = '×';
/** How long the typing must pause before the result count is announced (ms). */
const ANNOUNCE_DELAY_MS = 500;

type SearchOption = { kind: 'date'; year: number } | { kind: 'result'; result: SearchResult };

/** The date shown on a result row, at the record's precision, or null (a place, or no date). */
export function resultWhen(r: SearchRecord, lang: Lang, t: Translate): string | null {
  const kind = kindOf(r);
  if (r.f === undefined && r.t === undefined) return null;
  if (kind === 'event' && r.f !== undefined) return eventWhen({ interval: { start: r.f, end: r.t }, precisionYears: r.p ?? 1 }, lang, t).text;
  if (kind === 'entity' && r.f !== undefined) {
    const from = format(r.f, 1, lang);
    return r.t === undefined ? from : t('event.when.range', { from, to: format(r.t - 1, 1, lang) });
  }
  if (kind === 'person' && r.t !== undefined) {
    const death = format(r.t, Math.max(r.p ?? 1, 1), lang);
    return r.f === undefined ? death : t('event.when.range', { from: format(r.f, 1, lang), to: death });
  }
  return null;
}

/** The parts of a message around its `{name}`, so the name can carry its own `lang`. */
function around(t: Translate, key: MessageKey): [string, string] {
  const [before = '', after = ''] = t(key, { name: '\u0000' }).split('\u0000');
  return [before, after];
}

function ResultRow({ result }: { result: SearchResult }) {
  const { lang, t } = useI18n();
  const { record, name, nameLang } = result;
  const kind = kindOf(record);
  const when = resultWhen(record, lang, t);
  const shown = pickLabel(record.n, lang)?.text;
  const [before, after] = around(t, 'search.matched');
  return (
    <>
      <SourceText text={record.n} className="search-option-name" />
      <span className="search-option-meta">
        {kind && <span data-testid="search-option-kind">{t(KIND_KEYS[kind])}</span>}
        {when !== null && <span data-testid="search-option-when">{when}</span>}
      </span>
      {shown !== name && (
        <span className="search-option-matched" data-testid="search-option-matched">
          {before}
          <span lang={nameLang !== null && nameLang !== lang && nameLang !== 'mul' ? nameLang : undefined} dir="auto">{name}</span>
          {after}
        </span>
      )}
    </>
  );
}

export interface SearchBoxProps {
  /** A result was picked. */
  onPick(record: SearchRecord): void;
  /** "Go to <date>" was picked. */
  onDate(year: number): void;
  /** True while the phone's field is open over the top bar. */
  expanded: boolean;
  onExpanded(expanded: boolean): void;
}

export function SearchBox({ onPick, onDate, expanded, onExpanded }: SearchBoxProps) {
  const { lang, t } = useI18n();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<SearchView>({ status: 'idle' });
  /** The state the live region reads, set once the typing pauses. */
  const [announced, setAnnounced] = useState<{ view: SearchView; text: string } | null>(null);
  /** The search chunk could not be loaded: the box shows the failed notice, and Retry imports it again. */
  const [importFailed, setImportFailed] = useState(false);
  /** The option the reader made active, for the options it was chosen among. */
  const [chosen, setChosen] = useState<{ options: readonly unknown[]; index: number } | null>(null);
  const client = useRef<Promise<SearchClient> | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const listId = `${id}-list`;
  const hintId = `${id}-hint`;
  const fieldId = `${id}-field`;

  const getClient = useCallback(() => {
    const loading = (client.current ??= import('./client').then((m) => m.createSearchClient(setView)));
    // A failed import is forgotten, so the next use or Retry imports again.
    loading.catch(() => {
      if (client.current === loading) client.current = null;
      setImportFailed(true);
    });
    return loading;
  }, []);

  // Every change of the text or the language asks again. The answer for the latest query wins (`client.ts`).
  const hasText = text.trim() !== '';
  useEffect(() => {
    if (!hasText && client.current === null) return;
    let live = true;
    getClient().then(
      (c) => {
        setImportFailed(false);
        if (live) c.query(text, lang);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [text, lang, hasText, getClient]);

  /**
   * What the popup shows. Results answer the query they were asked for (`text`, `lang`); until the answer
   * for the current text arrives they stay on screen, but the query counts as loading, and Enter does not
   * pick one of them.
   */
  const fresh = view.status === 'results' && view.text === text && view.lang === lang;
  const status: SearchView['status'] = importFailed ? 'failed' : view.status === 'results' && !fresh ? 'loading' : view.status;

  const year = useMemo(() => (hasText ? parse(text, lang) : null), [text, lang, hasText]);
  const options = useMemo<SearchOption[]>(() => {
    const list: SearchOption[] = year === null ? [] : [{ kind: 'date', year }];
    if (view.status === 'results') for (const result of view.results) list.push({ kind: 'result', result });
    return list;
  }, [year, view]);

  // New options: the first is active, so Enter picks it (automatic selection).
  const active = chosen?.options === options ? chosen.index : options.length ? 0 : -1;
  const setActive = (index: number) => setChosen({ options, index });

  // Loading, then the result count, once the typing pauses, so a screen reader is not read every key.
  // A failure is announced by the notice's own live region.
  useEffect(() => {
    if (!hasText) return;
    const timer = setTimeout(() => setAnnounced({ view, text }), ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [view, text, hasText]);
  const settled = hasText && announced?.view === view && announced.text === text;
  const announce = !settled ? '' : status === 'loading' ? t('search.loading') : status === 'results' && view.status === 'results' ? t('search.count', { count: view.total }) : '';

  // A pointer outside closes the popup and leaves focus where the reader put it.
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
  }, [open]);

  /** Set by Escape or Close: once the field has folded, the Search button takes focus back. */
  const refocusToggle = useRef(false);

  // The phone's field takes focus when it opens. When Escape or Close folded it, the Search button takes
  // focus after the commit: before it, the button is still hidden and cannot take focus. Any other fold
  // (a pick, which focuses the panel) leaves focus alone.
  useEffect(() => {
    if (expanded) input.current?.focus();
    else if (refocusToggle.current) {
      refocusToggle.current = false;
      toggle.current?.focus();
    }
  }, [expanded]);

  const collapse = (focusToggle: boolean) => {
    setOpen(false);
    refocusToggle.current = focusToggle;
    onExpanded(false);
  };

  const pick = (i: number) => {
    const option = options[i];
    if (!option) return;
    setOpen(false);
    if (option.kind === 'date') {
      onDate(option.year);
      return;
    }
    // The panel's title takes focus (D9); on the phone the field folds away so the top bar shows again.
    if (expanded) onExpanded(false);
    onPick(option.result.record);
  };

  // An empty answer stays shown while the next one comes from the same folded bucket, so "No results" does
  // not flash "Loading names…" on every key.
  const empty = view.status === 'results' && view.total === 0 && year === null;
  const showPopup = open && hasText && (options.length > 0 || status === 'loading' || status === 'failed' || empty);
  const listed = showPopup && options.length > 0;
  const activeId = listed && active >= 0 ? `${id}-opt-${active}` : undefined;

  return (
    <div
      ref={root}
      className={expanded ? 'search expanded' : 'search'}
      data-testid="search"
      // Focus leaving the search closes the popup; moving to Retry or Close inside it does not.
      onBlur={(e) => {
        if (!root.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={toggle}
        type="button"
        className="topbar-button search-toggle"
        aria-expanded={expanded}
        aria-controls={fieldId}
        data-testid="search-toggle"
        onClick={() => onExpanded(!expanded)}
      >
        <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false">
          <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M12.6 12.6 17.5 17.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <span className="visually-hidden">{t('search.open')}</span>
      </button>
      <div className="search-field" id={fieldId}>
        <input
          ref={input}
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          aria-label={t('search.label')}
          aria-describedby={hintId}
          aria-autocomplete="list"
          aria-expanded={listed}
          aria-controls={listed ? listId : undefined}
          aria-activedescendant={activeId}
          placeholder={t('search.placeholder')}
          value={text}
          data-testid="search-input"
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            const kinds = options.map((o) => o.kind);
            const effect = onBoxKey({ open: showPopup, active, options: kinds, text: hasText, expanded, fresh, failed: status === 'failed' }, e.key, e.altKey);
            if (effect.handled) e.preventDefault();
            if (effect.open !== undefined) setOpen(effect.open);
            if (effect.active !== undefined) setActive(effect.active);
            if (effect.clear) {
              setText('');
              setOpen(false);
            }
            if (effect.collapse) collapse(true);
            if (effect.pick !== undefined) pick(effect.pick);
          }}
        />
        <span id={hintId} className="visually-hidden">{t('search.hint')}</span>
        <div role="status" aria-live="polite" className="visually-hidden" data-testid="search-announce">{announce}</div>
        <div className="search-popup" hidden={!showPopup} data-testid="search-popup">
          {listed && (
            <ul id={listId} role="listbox" aria-label={t('search.results')} aria-busy={status === 'loading'} className="search-list" data-testid="search-list">
              {options.map((option, i) => (
                <li
                  key={option.kind === 'date' ? 'date' : option.result.record.id}
                  id={`${id}-opt-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={i === active ? 'search-option active' : 'search-option'}
                  data-testid={option.kind === 'date' ? 'search-date' : 'search-option'}
                  data-id={option.kind === 'date' ? undefined : option.result.record.id}
                  // Keep focus in the field: the click picks, the field keeps the caret.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(i)}
                >
                  {option.kind === 'date' ? (
                    <span className="search-option-name">{t('search.date', { date: format(option.year, 1, lang) })}</span>
                  ) : (
                    <ResultRow result={option.result} />
                  )}
                </li>
              ))}
            </ul>
          )}
          {/* Only while a bucket loads: an answer from a bucket already folded takes about a millisecond, and the list says aria-busy meanwhile. */}
          {(view.status === 'loading' || (status === 'loading' && options.length === 0 && !empty)) && <p className="search-note" data-testid="search-loading">{t('search.loading')}</p>}
          {empty && <p className="search-note" data-testid="search-empty">{t('search.empty', { query: text.trim() })}</p>}
          {fresh && view.status === 'results' && view.total > view.results.length && (
            <p className="search-note" data-testid="search-more">{t('search.more', { shown: view.results.length, count: view.total })}</p>
          )}
          <Notice
            text={showPopup && status === 'failed' ? t('search.failed') : null}
            retryLabel={t('search.retry')}
            onRetry={() => {
              // The chunk failed: import it again and ask anew. Otherwise the client fetches the failed bucket again.
              if (importFailed) {
                setImportFailed(false);
                void getClient().then((c) => c.query(text, lang), () => {});
              } else void getClient().then((c) => c.retry(), () => {});
            }}
            focusAfter={() => input.current?.focus()}
            testId="search-notice"
          />
        </div>
        {/* After the popup, so on the phone Tab reaches Retry before Close. */}
        <button type="button" className="search-close" aria-label={t('search.close')} data-testid="search-close" onClick={() => collapse(true)}>
          <span aria-hidden="true">{CLOSE_GLYPH}</span>
        </button>
      </div>
    </div>
  );
}
