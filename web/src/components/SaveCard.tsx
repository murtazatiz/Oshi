'use client';

import { useState } from 'react';
import { getPlatformMeta } from '@/lib/platforms';
import type { Save } from '@/lib/types';
import styles from './SaveCard.module.css';

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function formatSavedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** One Save in the Library grid (read-only until the reading panel ticket). */
export function SaveCard({ save }: { save: Save }) {
  const platform = getPlatformMeta(save.platform);
  const [hasImageFailed, setHasImageFailed] = useState(false);

  const isProcessing = save.processing_status === 'pending' || save.processing_status === 'processing';
  const hasFailed = save.processing_status === 'failed';
  const showImage = Boolean(save.thumbnail_url) && !hasImageFailed;
  const title = save.title?.trim() || hostnameOf(save.url);

  return (
    <article className={styles.card} data-status={save.status} aria-busy={isProcessing}>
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
          {title}
        </h3>

        {isProcessing && (
          <p className={styles.processing}>
            <span className={styles.spinner} aria-hidden="true" /> Sorting with AI…
          </p>
        )}
        {hasFailed && <p className={styles.failed}>Couldn&apos;t process this link</p>}
        {!isProcessing && !hasFailed && save.summary && <p className={styles.summary}>{save.summary}</p>}

        <p className={styles.meta}>
          {save.category && <span className={styles.category}>{save.category.name}</span>}
          <span>{formatSavedAt(save.saved_at)}</span>
        </p>
      </div>
    </article>
  );
}
