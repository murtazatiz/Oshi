'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  type AddOutcome,
  type Bookmark,
  extractLinks,
  type ImportProgress,
  type ImportSummary,
  normaliseLink,
  parseBookmarksFile,
  saveLinks,
} from '@/lib/addLinks';
import { hostnameOf } from '@/lib/format';
import { FREE_MONTHLY_SAVE_LIMIT } from '@/lib/limits';
import styles from './AddLinksDialog.module.css';

type Tab = 'one' | 'several' | 'bookmarks';

const TABS: { id: Tab; label: string }[] = [
  { id: 'one', label: 'One link' },
  { id: 'several', label: 'Several links' },
  { id: 'bookmarks', label: 'Bookmarks file' },
];

/** Bigger than any real bookmarks export; stops a wrong file from freezing the tab. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

export interface AddLinksDialogProps {
  isOnline: boolean;
  /** null for Pro and Trial (no limit), otherwise saves left this month */
  freeSavesLeft: number | null;
  /** URLs already in the Library, to mark bookmarks that are saved already */
  savedUrls: ReadonlySet<string>;
  addSave: (url: string) => Promise<AddOutcome>;
  onClose: () => void;
  /** A single link was saved */
  onAdded: () => void;
  /** A batch finished (counts and the profile need a refresh) */
  onBatchFinished: (summary: ImportSummary) => void;
  /** Open an existing Save (the "already saved" link) */
  onOpenSave: (id: string) => void;
}

/**
 * "Add links" (#15): one link, several pasted at once, or a browser
 * bookmarks file. Every link goes through POST /saves, so the AI sorts it
 * exactly as it does a link shared from the phone. Render it only while it's
 * open: it opens as a modal on mount and starts fresh every time.
 */
export function AddLinksDialog(props: AddLinksDialogProps) {
  const { onClose } = props;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<Tab>('one');
  const batch = useBatch(props.addSave, props.onBatchFinished);
  const isBusy = batch.phase === 'running';
  const tabIds = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    // Straight into the link box, ready to paste.
    dialog.querySelector<HTMLInputElement>('[data-first-field]')?.focus();
    // No close() on cleanup: unmounting removes it, and a close event here
    // would tell the Library the person closed it.
  }, []);

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>): void {
    // Esc while links are being saved: keep going, the Stop button is right there.
    if (isBusy) event.preventDefault();
  }

  function handleTabKeys(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const index = TABS.findIndex((t) => t.id === tab);
    const next = TABS[(index + (event.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
    if (!next) return;
    setTab(next.id);
    document.getElementById(`${tabIds}-${next.id}`)?.focus();
  }

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={`${tabIds}-title`}
      onCancel={handleCancel}
      onClose={onClose}
    >
      <div className={styles.header}>
        <h2 id={`${tabIds}-title`} className={styles.title}>
          Add links
        </h2>
        <button type="button" className={styles.close} onClick={onClose} aria-label="Close" disabled={isBusy}>
          ×
        </button>
      </div>

      <div className={styles.tabs} role="tablist" aria-label="How to add" onKeyDown={handleTabKeys}>
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`${tabIds}-${t.id}`}
            type="button"
            role="tab"
            className={styles.tab}
            aria-selected={tab === t.id}
            aria-controls={`${tabIds}-panel`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            disabled={isBusy}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div
        id={`${tabIds}-panel`}
        className={styles.body}
        role="tabpanel"
        aria-labelledby={`${tabIds}-${tab}`}
      >
        {props.freeSavesLeft !== null && <FreePlanNote left={props.freeSavesLeft} />}
        {!props.isOnline && <p className={styles.offline}>You&apos;re offline. Links can be added once you&apos;re back online.</p>}

        {batch.phase === 'running' && batch.progress && (
          <BatchProgress progress={batch.progress} onStop={batch.stop} isStopping={batch.isStopping} />
        )}
        {batch.phase === 'finished' && batch.summary && (
          <BatchSummary
            summary={batch.summary}
            onRetryFailed={() => void batch.start(batch.summary?.failedUrls ?? [])}
            onAddMore={batch.reset}
            onDone={onClose}
            canRetry={props.isOnline}
            isSaveLimitExplained={props.freeSavesLeft === 0}
          />
        )}
        {batch.phase === 'idle' && tab === 'one' && <OneLink {...props} />}
        {batch.phase === 'idle' && tab === 'several' && (
          <SeveralLinks isOnline={props.isOnline} onStart={(urls) => void batch.start(urls)} />
        )}
        {batch.phase === 'idle' && tab === 'bookmarks' && (
          <BookmarksFile
            isOnline={props.isOnline}
            savedUrls={props.savedUrls}
            onStart={(urls) => void batch.start(urls)}
          />
        )}
      </div>
    </dialog>
  );
}

// ── Free plan note ───────────────────────────────────────────────────────────

function FreePlanNote({ left }: { left: number }) {
  return (
    <p className={styles.planNote} data-empty={left === 0 || undefined}>
      {left === 0
        ? `You've used this month's ${FREE_MONTHLY_SAVE_LIMIT} free saves. ${freeSavesRestart()}`
        : `Free plan: ${left} of ${FREE_MONTHLY_SAVE_LIMIT} saves left this month (phone and web together).`}
    </p>
  );
}

/** "They start again on 1 January." */
function freeSavesRestart(): string {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `Oshi Pro has no limit, or your free saves start again on ${first.toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}.`;
}

/** The person-facing words for a Free-plan limit refusal. */
function limitWords(code: string, serverMessage: string): string {
  if (code === 'SAVE_LIMIT_REACHED') {
    return `You've used this month's ${FREE_MONTHLY_SAVE_LIMIT} free saves (phone and web together). ${freeSavesRestart()}`;
  }
  // CATEGORY_LIMIT_REACHED: the server says how many custom Categories there are.
  return serverMessage;
}

// ── One link ─────────────────────────────────────────────────────────────────

type OneLinkResult =
  | { kind: 'duplicate'; saveId: string }
  | { kind: 'error'; message: string }
  | null;

function OneLink({ isOnline, addSave, onAdded, onOpenSave }: AddLinksDialogProps) {
  const [text, setText] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [result, setResult] = useState<OneLinkResult>(null);
  const resultId = useId();

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const url = normaliseLink(text);
    if (!url) {
      setResult({ kind: 'error', message: "That doesn't look like a link. Paste the whole address, like https://…" });
      return;
    }
    setIsSaving(true);
    setResult(null);
    const outcome = await addSave(url);
    setIsSaving(false);
    switch (outcome.kind) {
      case 'added':
        setText('');
        onAdded();
        return;
      case 'duplicate':
        setResult({ kind: 'duplicate', saveId: outcome.saveId });
        return;
      case 'limit':
        setResult({ kind: 'error', message: limitWords(outcome.code, outcome.message) });
        return;
      case 'rate-limited':
        setResult({ kind: 'error', message: "That's a lot of links at once. Wait a minute, then try again." });
        return;
      case 'failed':
        setResult({ kind: 'error', message: outcome.message });
    }
  }

  return (
    <form className={styles.stack} onSubmit={(e) => void handleSubmit(e)}>
      <label className={styles.label} htmlFor={`${resultId}-input`}>
        Paste a link from anywhere: a video, a post, an article
      </label>
      <div className={styles.inlineForm}>
        <input
          id={`${resultId}-input`}
          data-first-field
          className={styles.input}
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setResult(null);
          }}
          aria-describedby={result ? resultId : undefined}
          aria-invalid={result?.kind === 'error' || undefined}
        />
        <button type="submit" className={styles.primary} disabled={!isOnline || isSaving || text.trim() === ''}>
          {isSaving ? 'Saving…' : 'Save'}
        </button>
      </div>
      <p className={styles.hint}>Oshi&apos;s AI sorts it into one of your Categories and writes a summary.</p>
      {result?.kind === 'duplicate' && (
        <p id={resultId} className={styles.notice} role="status">
          That link is already in your Library.{' '}
          <button type="button" className={styles.linkButton} onClick={() => onOpenSave(result.saveId)}>
            Open it
          </button>
        </p>
      )}
      {result?.kind === 'error' && (
        <p id={resultId} className={styles.error} role="alert">
          {result.message}
        </p>
      )}
    </form>
  );
}

// ── Several links ────────────────────────────────────────────────────────────

function SeveralLinks({ isOnline, onStart }: { isOnline: boolean; onStart: (urls: string[]) => void }) {
  const [text, setText] = useState('');
  const { urls, ignoredLines } = useMemo(() => extractLinks(text), [text]);
  const fieldId = useId();

  return (
    <form
      className={styles.stack}
      onSubmit={(e) => {
        e.preventDefault();
        if (urls.length > 0) onStart(urls);
      }}
    >
      <label className={styles.label} htmlFor={fieldId}>
        Paste links, one per line
      </label>
      <textarea
        id={fieldId}
        className={styles.textarea}
        rows={8}
        spellCheck={false}
        placeholder={'https://www.youtube.com/watch?v=…\nhttps://www.instagram.com/reel/…\nhttps://example.com/article'}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <p className={styles.hint} role="status">
        {urls.length === 0 ? 'No links yet.' : `${plural(urls.length, 'link')} found.`}
        {ignoredLines > 0 && ` ${plural(ignoredLines, 'line')} without a link will be skipped.`}
      </p>
      <div className={styles.footer}>
        <button type="submit" className={styles.primary} disabled={!isOnline || urls.length === 0}>
          {urls.length > 0 ? `Save ${plural(urls.length, 'link')}` : 'Save links'}
        </button>
      </div>
    </form>
  );
}

// ── Bookmarks file ───────────────────────────────────────────────────────────

interface Choice extends Bookmark {
  isChosen: boolean;
  isSaved: boolean;
}

function BookmarksFile({
  isOnline,
  savedUrls,
  onStart,
}: {
  isOnline: boolean;
  savedUrls: ReadonlySet<string>;
  onStart: (urls: string[]) => void;
}) {
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function readFile(file: File): Promise<void> {
    setError(null);
    if (file.size > MAX_FILE_BYTES) {
      setError("That file is too big to be a bookmarks export. Choose the .html file your browser saved.");
      return;
    }
    const bookmarks = parseBookmarksFile(await file.text());
    if (bookmarks.length === 0) {
      setError("We couldn't find any links in that file. Choose the .html file your browser exported.");
      return;
    }
    setFileName(file.name);
    setFilter('');
    setChoices(bookmarks.map((b) => ({ ...b, isSaved: savedUrls.has(b.url), isChosen: !savedUrls.has(b.url) })));
  }

  const visible = useMemo(() => {
    if (!choices) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return choices;
    return choices.filter((c) => `${c.title} ${c.url} ${c.folder}`.toLowerCase().includes(q));
  }, [choices, filter]);
  const chosenCount = choices?.filter((c) => c.isChosen).length ?? 0;

  function setChosen(urls: Set<string>, isChosen: boolean): void {
    setChoices((current) => current?.map((c) => (urls.has(c.url) ? { ...c, isChosen } : c)) ?? null);
  }

  if (!choices) {
    return (
      <div className={styles.stack}>
        <div
          className={styles.dropZone}
          data-dragging={isDragging || undefined}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const file = e.dataTransfer.files[0];
            if (file) void readFile(file);
          }}
        >
          <p className={styles.dropTitle}>Drop your bookmarks file here</p>
          <p className={styles.hint}>or</p>
          <button type="button" className={styles.secondary} onClick={() => fileInputRef.current?.click()}>
            Choose a file
          </button>
          <input
            ref={fileInputRef}
            className={styles.hiddenInput}
            type="file"
            accept=".html,.htm,text/html"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void readFile(file);
            }}
          />
        </div>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <details className={styles.howTo}>
          <summary>How to export your bookmarks</summary>
          <ul>
            <li>
              <strong>Chrome or Edge:</strong> open the Bookmark manager (Ctrl+Shift+O, or ⌘+Option+B on a Mac), click
              ⋮ at the top right, then <em>Export bookmarks</em>.
            </li>
            <li>
              <strong>Safari:</strong> File → Export → <em>Bookmarks…</em>
            </li>
            <li>
              <strong>Firefox:</strong> Bookmarks → Manage bookmarks, then Import and Backup →{' '}
              <em>Export Bookmarks to HTML…</em>
            </li>
          </ul>
        </details>
      </div>
    );
  }

  const visibleUrls = new Set(visible.map((c) => c.url));
  return (
    <form
      className={styles.stack}
      onSubmit={(e) => {
        e.preventDefault();
        const urls = choices.filter((c) => c.isChosen).map((c) => c.url);
        if (urls.length > 0) onStart(urls);
      }}
    >
      <div className={styles.fileBar}>
        <p className={styles.hint}>
          <strong>{plural(choices.length, 'link')}</strong> in {fileName}
        </p>
        <button type="button" className={styles.linkButton} onClick={() => setChoices(null)}>
          Choose another file
        </button>
      </div>
      <div className={styles.listTools}>
        <input
          className={styles.input}
          type="search"
          placeholder="Filter by title, address or folder"
          aria-label="Filter bookmarks"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button type="button" className={styles.linkButton} onClick={() => setChosen(visibleUrls, true)}>
          Select all
        </button>
        <button type="button" className={styles.linkButton} onClick={() => setChosen(visibleUrls, false)}>
          Select none
        </button>
      </div>
      <ul className={styles.bookmarkList} aria-label="Bookmarks">
        {visible.map((c) => (
          <li key={c.url}>
            <label className={styles.bookmark}>
              <input type="checkbox" checked={c.isChosen} onChange={(e) => setChosen(new Set([c.url]), e.target.checked)} />
              <span className={styles.bookmarkText}>
                <span className={styles.bookmarkTitle}>{c.title}</span>
                <span className={styles.bookmarkMeta}>
                  {hostnameOf(c.url)}
                  {c.folder && ` · ${c.folder}`}
                  {c.isSaved && <span className={styles.savedBadge}>Already saved</span>}
                </span>
              </span>
            </label>
          </li>
        ))}
        {visible.length === 0 && <li className={styles.hint}>No bookmarks match “{filter}”.</li>}
      </ul>
      <div className={styles.footer}>
        <button type="submit" className={styles.primary} disabled={!isOnline || chosenCount === 0}>
          {chosenCount > 0 ? `Save ${plural(chosenCount, 'link')}` : 'Choose links to save'}
        </button>
      </div>
    </form>
  );
}

// ── Saving a batch ───────────────────────────────────────────────────────────

type BatchPhase = 'idle' | 'running' | 'finished';

function useBatch(addSave: (url: string) => Promise<AddOutcome>, onFinished: (summary: ImportSummary) => void) {
  const [phase, setPhase] = useState<BatchPhase>('idle');
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [isStopping, setIsStopping] = useState(false);
  const controller = useRef<AbortController | null>(null);

  const start = useCallback(
    async (urls: string[]): Promise<void> => {
      if (urls.length === 0) return;
      controller.current = new AbortController();
      setIsStopping(false);
      setSummary(null);
      setProgress({ done: 0, total: urls.length, isPaused: false });
      setPhase('running');
      const result = await saveLinks(urls, addSave, setProgress, controller.current.signal);
      controller.current = null;
      setSummary(result);
      setPhase('finished');
      onFinished(result);
    },
    [addSave, onFinished],
  );

  const stop = useCallback(() => {
    setIsStopping(true);
    controller.current?.abort();
  }, []);

  // The dialog went away mid-batch (sign-out, or the browser forced it shut): stop after the link in flight.
  useEffect(() => () => controller.current?.abort(), []);

  const reset = useCallback(() => {
    setPhase('idle');
    setProgress(null);
    setSummary(null);
  }, []);

  return { phase, progress, summary, isStopping, start, stop, reset };
}

function BatchProgress({
  progress,
  onStop,
  isStopping,
}: {
  progress: ImportProgress;
  onStop: () => void;
  isStopping: boolean;
}) {
  const shown = Math.min(progress.done + 1, progress.total);
  return (
    <div className={styles.stack}>
      <p className={styles.progressText} role="status">
        {progress.isPaused
          ? `Pausing for a moment so Oshi isn't overloaded… (${progress.done} of ${progress.total} done)`
          : `Saving ${shown} of ${progress.total}…`}
      </p>
      <progress className={styles.progress} max={progress.total} value={progress.done} />
      <p className={styles.hint}>Keep this tab open until it finishes. The AI sorts each link as it arrives.</p>
      <div className={styles.footer}>
        <button type="button" className={styles.secondary} onClick={onStop} disabled={isStopping}>
          {isStopping ? 'Stopping…' : 'Stop'}
        </button>
      </div>
    </div>
  );
}

function BatchSummary({
  summary,
  onRetryFailed,
  onAddMore,
  onDone,
  canRetry,
  isSaveLimitExplained,
}: {
  summary: ImportSummary;
  onRetryFailed: () => void;
  onAddMore: () => void;
  onDone: () => void;
  canRetry: boolean;
  /** The Free plan note above already says the month's saves are used up. */
  isSaveLimitExplained: boolean;
}) {
  const failed = summary.failedUrls.length;
  return (
    <div className={styles.stack}>
      <p className={styles.summaryTitle} role="status">
        {summary.added > 0 ? `${plural(summary.added, 'link')} saved` : 'No new links saved'}
      </p>
      <ul className={styles.summaryList}>
        {summary.duplicates > 0 && <li>{plural(summary.duplicates, 'link was', 'links were')} already in your Library</li>}
        {failed > 0 && <li className={styles.errorText}>{plural(failed, "link couldn't", "links couldn't")} be saved</li>}
        {summary.limit && (
          <li className={styles.errorText}>
            {plural(summary.notTried, 'link was', 'links were')} not saved
            {summary.limit.code === 'SAVE_LIMIT_REACHED' && isSaveLimitExplained
              ? ': the monthly limit was reached.'
              : `. ${limitWords(summary.limit.code, summary.limit.message)}`}
          </li>
        )}
        {summary.wasStopped && summary.notTried > 0 && (
          <li>Stopped: {plural(summary.notTried, 'link was', 'links were')} not saved</li>
        )}
      </ul>
      {failed > 0 && (
        <details className={styles.howTo}>
          <summary>Show the links that couldn&apos;t be saved</summary>
          <ul className={styles.failedList}>
            {summary.failedUrls.map((url) => (
              <li key={url}>{url}</li>
            ))}
          </ul>
        </details>
      )}
      {summary.added > 0 && <p className={styles.hint}>They&apos;re at the top of your Library while the AI sorts them.</p>}
      <div className={styles.footer}>
        {failed > 0 && (
          <button type="button" className={styles.secondary} onClick={onRetryFailed} disabled={!canRetry}>
            {failed === 1 ? 'Try it again' : `Try those ${failed} again`}
          </button>
        )}
        <button type="button" className={styles.secondary} onClick={onAddMore}>
          Add more
        </button>
        <button type="button" className={styles.primary} onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}

function plural(n: number, one: string, many?: string): string {
  if (many !== undefined) return `${n} ${n === 1 ? one : many}`;
  return `${n} ${one}${n === 1 ? '' : 's'}`;
}
