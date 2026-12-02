'use client';

import { useState } from 'react';
import { initialsOf } from '@/lib/avatar';
import styles from './Avatar.module.css';

interface AvatarProps {
  /** The display name, or the email when there's none: the initials come from it */
  name: string;
  url?: string | null | undefined;
  size: 'small' | 'large';
}

/** The person's photo in a circle, or their initials when there's none (as on the phone). */
export function Avatar({ name, url, size }: AvatarProps) {
  // A signed photo link can expire; fall back to the initials rather than a broken image.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const hasImage = Boolean(url) && failedUrl !== url;
  return (
    <span className={styles.avatar} data-size={size} aria-hidden="true">
      {hasImage && url ? (
        // A plain <img>: the signed Supabase link is used as it is, not re-served by Next.
        <img className={styles.image} src={url} alt="" onError={() => setFailedUrl(url)} />
      ) : (
        initialsOf(name)
      )}
    </span>
  );
}
