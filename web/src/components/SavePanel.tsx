'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import analytics from '@/lib/analytics';
import { formatEstimatedTime, formatLongDate, hostnameOf } from '@/lib/format';
import { getPlatformMeta } from '@/lib/platforms';
import type { Category, Save, SaveStatus } from '@/lib/types';
import styles from './SavePanel.module.css';

/** Notes save themselves this long after the last keystroke, as on the phone. */
const NOTE_SAVE_DELAY_MS = 800;
const NOTE_MAX_LENGTH = 5000;

const STATUS_OPTIONS: { value: SaveStatus; label: string }[] = [
  { value: 'unread', label: 'Unread' },
  { value: 'done', label: 'Done' },
  { value: 'skipped', label: 'Skipped' },
];

type NoteState = 'idle' | 'saving' | 'saved' | 'failed';

export interface SavePanelProps {
  save: Save;
  categories: Category[];
  /** Pro and Trial accounts see the AI's tags. */
  showTags: boolean;
  /** Offline: every action is paused (no offline queue on the web, ADR-0027). */
  isOnline: boolean;
  onClose: () => void;
  onSetStatus: (id: string, status: SaveStatus) => void;
  onMove: (id: string, categoryId: string) => void;
  /** Resolves false when the note couldn't be saved. */
  onSaveNote: (id: string, note: string) => Promise<boolean>;
  onDelete: (id: string) => void;
  onRetry: (id: string) => void;
}

/**
 * The reading panel beside the Library (#14): everything about one Save and
 * what can be done with it. It sits beside the grid on wide screens and over
 * it on narrow ones; Esc or × closes it.
 */
export function SavePanel({
  save,
  categories,
  showTags,
  isOnline,
  onClose,
  onSetStatus,
  onMove,
  onSaveNote,
  onDelete,
  onRetry,
}: SavePanelProps) {
  const platform = getPlatformMeta(save.platform);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [hasImageFailed, setHasImageFailed] = useState(false);

  // ── Notes: typed locally, saved 800ms after the last keystroke ──────────
  const [note, setNote] = useState(save.user_note ?? '');
  const [noteState, setNoteState] = useState<NoteState>('idle');
  /** A typed note not yet saved: which Save it belongs to, and its timer. */
  const pendingNote = useRef<{ saveId: string; text: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  /** True from the first keystroke until that text is saved. */
  const isNoteDirty = useRef(false);

  const sendNote = useCallback(
    async (saveId: string, text: string): Promise<void> => {
      setNoteState('saving');
      const isSaved = await onSaveNote(saveId, text);
      // A later keystroke has its own save on the way; let that one report.
      if (pendingNote.current) return;
      setNoteState(isSaved ? 'saved' : 'failed');
      if (isSaved) isNoteDirty.current = false;
    },
    [onSaveNote],
  );

  /** Save a typed note now instead of waiting (closing, switching, deleting). */
  const flushNote = useCallback(async (): Promise<void> => {
    const pending = pendingNote.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingNote.current = null;
    await sendNote(pending.saveId, pending.text);
  }, [sendNote]);

  function handleNoteChange(text: string): void {
    setNote(text);
    isNoteDirty.current = true;
    setNoteState('idle');
    if (pendingNote.current) clearTimeout(pendingNote.current.timer);
    const saveId = save.id;
    const timer = setTimeout(() => {
      pendingNote.current = null;
      void sendNote(saveId, text);
    }, NOTE_SAVE_DELAY_MS);
    pendingNote.current = { saveId, text, timer };
  }

  // Another Save opened in the panel: save the last one's note, show this one's.
  useEffect(() => {
    setNote(save.user_note ?? '');
    setNoteState('idle');
    isNoteDirty.current = false;
    setHasImageFailed(false);
    headingRef.current?.focus();
    return () => {
      void flushNote();
    };
    // Only when a different Save opens; live edits to the note are handled below.
  }, [save.id]);

  // The note changed on another device while nothing is being typed here.
  useEffect(() => {
    if (!isNoteDirty.current) setNote(save.user_note ?? '');
  }, [save.user_note]);

  // Esc closes, from anywhere on the page except an open dialog (which Esc closes instead).
  const close = useCallback(() => {
    void flushNote();
    onClose();
  }, [flushNote, onClose]);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('dialog')) return;
      close();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [close]);

  async function handleDelete(): Promise<void> {
    // Save the note first, so undo brings back what was typed.
    await flushNote();
    onDelete(save.id);
  }

  const isProcessing = save.processing_status === 'pending' || save.processing_status === 'processing';
  const hasFailed = save.processing_status === 'failed';
  const title = save.title?.trim() || hostnameOf(save.url);
  const estimatedTime = formatEstimatedTime(save.estimated_time_seconds, save.content_type);
  const showImage = Boolean(save.thumbnail_url) && !hasImageFailed;
  const isCategoryKnown = save.category ? categories.some((c) => c.id === save.category?.id) : false;

  return (
    <>
      {/* Narrow screens: the panel covers the grid; tapping outside closes it. */}
      <div className={styles.scrim} onClick={close} aria-hidden="true" />
      <aside className={styles.panel} aria-labelledby="save-panel-title">
        <div className={styles.topBar}>
          <span className={styles.platform}>
            <span aria-hidden="true">{platform.icon}</span> {platform.label}
          </span>
          <button type="button" className={styles.close} onClick={close} aria-label="Close">
            ×
          </button>
        </div>

        <div className={styles.scroll}>
          <div
            className={styles.thumb}
            style={{ background: `linear-gradient(135deg, ${platform.gradient[0]}, ${platform.gradient[1]})` }}
          >
            {showImage ? (
              <img
                className={styles.image}
                src={save.thumbnail_url ?? ''}
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setHasImageFailed(true)}
              />
            ) : (
              <span className={styles.thumbIcon} aria-hidden="true">
                {platform.icon}
              </span>
            )}
          </div>

          <h2 id="save-panel-title" ref={headingRef} tabIndex={-1} className={styles.title}>
            {title}
          </h2>

          <p className={styles.meta}>
            {save.creator_name && <span>{save.creator_name}</span>}
            <span>Saved {formatLongDate(save.saved_at)}</span>
            {estimatedTime && <span>{estimatedTime}</span>}
          </p>

          {save.link_status === 'private' && (
            <p className={styles.notice}>🔒 This content is now private or requires login.</p>
          )}
          {save.link_status === 'unavailable' && (
            <p className={styles.notice}>⚠️ This content may no longer be available.</p>
          )}

          {isProcessing && (
            <p className={styles.processing} role="status">
              <span className={styles.spinner} aria-hidden="true" /> Sorting with AI…
            </p>
          )}
          {hasFailed && (
            <div className={styles.failedBox} role="status">
              <p>We couldn&apos;t process this link.</p>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => onRetry(save.id)}
                disabled={!isOnline}
              >
                Try again
              </button>
            </div>
          )}
          {!isProcessing && save.summary && <p className={styles.summary}>{save.summary}</p>}

          {showTags && save.tags.length > 0 && (
            <ul className={styles.tags} aria-label="Tags">
              {save.tags.map((tag) => (
                <li key={tag} className={styles.tag}>
                  #{tag}
                </li>
              ))}
            </ul>
          )}

          <a
            className={styles.openOriginal}
            href={save.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => analytics.saveLinkOpened(save.id, save.platform)}
          >
            Open original <span aria-hidden="true">↗</span>
          </a>

          <section className={styles.section} aria-label="Actions">
            <div className={styles.field}>
              <span className={styles.label} id="save-panel-status">
                Status
              </span>
              <div className={styles.segmented} role="group" aria-labelledby="save-panel-status">
                {STATUS_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={styles.segment}
                    aria-pressed={save.status === option.value}
                    onClick={() => save.status !== option.value && onSetStatus(save.id, option.value)}
                    disabled={!isOnline}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.field}>
              <label className={styles.label} htmlFor="save-panel-category">
                Category
              </label>
              <select
                id="save-panel-category"
                className={styles.select}
                value={isCategoryKnown ? save.category?.id : ''}
                onChange={(e) => e.target.value && onMove(save.id, e.target.value)}
                disabled={!isOnline || isProcessing}
              >
                {!isCategoryKnown && (
                  <option value="" disabled>
                    {isProcessing ? 'Sorting with AI…' : 'Not sorted yet'}
                  </option>
                )}
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.emoji ? `${c.emoji} ` : ''}
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <span className={styles.labelRow}>
                <label className={styles.label} htmlFor="save-panel-note">
                  Your note
                </label>
                <NoteStatus state={noteState} />
              </span>
              <textarea
                id="save-panel-note"
                className={styles.note}
                value={note}
                onChange={(e) => handleNoteChange(e.target.value)}
                onBlur={() => void flushNote()}
                maxLength={NOTE_MAX_LENGTH}
                rows={4}
                placeholder="Why did you save this?"
                readOnly={!isOnline}
              />
              {noteState === 'failed' && (
                <span className={styles.noteError} role="alert">
                  Couldn&apos;t save your note. Your text is still here.{' '}
                  <button type="button" className={styles.linkButton} onClick={() => void sendNote(save.id, note)}>
                    Try again
                  </button>
                </span>
              )}
            </div>
          </section>

          {!isOnline && <p className={styles.offlineHint}>You&apos;re offline, so changes are paused.</p>}

          <button
            type="button"
            className={styles.deleteButton}
            onClick={() => void handleDelete()}
            disabled={!isOnline}
          >
            Delete Save
          </button>
        </div>
      </aside>
    </>
  );
}

function NoteStatus({ state }: { state: NoteState }) {
  const text = state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : '';
  return (
    <span className={styles.noteStatus} role="status">
      {text}
    </span>
  );
}
