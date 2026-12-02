'use client';

import { memo, useState } from 'react';
import { formatShortDate, hostnameOf } from '@/lib/format';
import { snippetAround, splitForHighlight, type ViewMode } from '@/lib/libraryFilter';
import { getPlatformMeta } from '@/lib/platforms';
import type { Save } from '@/lib/types';
import styles from './SaveCard.module.css';

interface SaveCardProps {
  save: Save;
  isSelected: boolean;
  onOpen: (id: string) => void;
  /** The Library search; matches are highlighted (PRD §3.3.8) */
  searchQuery: string;
  variant: ViewMode;
}

/** Text with every match of the search marked. */
function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {splitForHighlight(text, query).map((part, i) =>
        part.isMatch ? (
          <mark key={i} className={styles.mark}>
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

/**
 * One Save in the Library, as a grid card or a list row. Clicking anywhere on
 * it opens the reading panel. Memoised: a search or a live change re-renders
 * only the cards it touches.
 */
export const SaveCard = memo(function SaveCard({ save, isSelected, onOpen, searchQuery, variant }: SaveCardProps) {
  const platform = getPlatformMeta(save.platform);
  const [hasImageFailed, setHasImageFailed] = useState(false);

  const isProcessing = save.processing_status === 'pending' || save.processing_status === 'processing';
  const hasFailed = save.processing_status === 'failed';
  const showImage = Boolean(save.thumbnail_url) && !hasImageFailed;
  const title = save.title?.trim() || hostnameOf(save.url);
  const query = searchQuery.trim();
  const noteMatch =
    query && save.user_note && save.user_note.toLowerCase().includes(query.toLowerCase())
      ? snippetAround(save.user_note, query)
      : null;

  return (
    <article
      className={styles.card}
      data-variant={variant}
      data-status={save.status}
      data-selected={isSelected || undefined}
      data-save-id={save.id}
      aria-busy={isProcessing}
    >
      <div
        className={styles.thumb}
        style={{ background: `linear-gradient(135deg, ${platform.gradient[0]}, ${platform.gradient[1]})` }}
      >
        {showImage ? (
          // Thumbnails come from any platform's CDN, so a plain <img> rather than next/image.
          <img
            className={styles.image}
            src={save.thumbnail_url ?? ''}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setHasImageFailed(true)}
          />
        ) : (
          <span className={styles.thumbIcon} aria-hidden="true">
            {platform.icon}
          </span>
        )}
        <span className={styles.platformBadge}>
          <span aria-hidden="true">{platform.icon}</span> {platform.label}
        </span>
        {save.status !== 'unread' && (
          <span className={styles.statusBadge}>{save.status === 'done' ? '✓ Done' : 'Skipped'}</span>
        )}
      </div>

      <div className={styles.body}>
        <h3 className={styles.title} title={title}>
          {/* The button's hit area stretches over the whole card (CSS ::after). */}
          <button
            type="button"
            className={styles.open}
            onClick={() => onOpen(save.id)}
            aria-current={isSelected || undefined}
          >
            <Highlighted text={title} query={query} />
          </button>
        </h3>

        {isProcessing && (
          <p className={styles.processing}>
            <span className={styles.spinner} aria-hidden="true" /> Sorting with AI…
          </p>
        )}
        {hasFailed && <p className={styles.failed}>Couldn&apos;t process this link</p>}
        {!isProcessing && !hasFailed && save.summary && (
          <p className={styles.summary}>
            <Highlighted text={save.summary} query={query} />
          </p>
        )}
        {noteMatch && (
          <p className={styles.noteMatch}>
            <span className={styles.noteLabel}>Your note:</span> <Highlighted text={noteMatch} query={query} />
          </p>
        )}

        <p className={styles.meta}>
          {save.category && <span className={styles.category}>{save.category.name}</span>}
          <span>{formatShortDate(save.saved_at)}</span>
        </p>
      </div>
    </article>
  );
});
