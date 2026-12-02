'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { formatDate } from '@/lib/plan';
import styles from './CategoryDialogs.module.css';

interface AccountRestorePromptProps {
  /** When the account will be removed for good (GET /users/me purge_after) */
  purgeAfter: string | undefined;
  onRestore: () => Promise<string | null>;
  onKeepDeleted: () => Promise<void>;
}

/**
 * "Welcome back" for an account waiting to be deleted (PRD §3.7.5, #19), as
 * on the phone (AccountRestorePrompt). It can't be dismissed: the person
 * either restores the account or signs out and leaves it to be deleted.
 */
export function AccountRestorePrompt({ purgeAfter, onRestore, onKeepDeleted }: AccountRestorePromptProps) {
  const ids = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState<'restore' | 'leave' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  async function restore(): Promise<void> {
    setBusy('restore');
    setError(null);
    const message = await onRestore();
    if (message) {
      setError(message);
      setBusy(null);
    }
  }

  return (
    <dialog
      ref={ref}
      className={`${styles.dialog} ${styles.small}`}
      aria-labelledby={`${ids}-title`}
      aria-describedby={`${ids}-text`}
      onCancel={(event) => event.preventDefault()}
    >
      <div className={styles.header}>
        <h2 id={`${ids}-title`} className={styles.title}>
          Welcome back
        </h2>
      </div>
      <div className={styles.body}>
        <p id={`${ids}-text`} className={styles.confirmText}>
          Your Oshi account is scheduled for deletion. Restore it now to keep your Saves and Categories, or it will be
          permanently deleted{purgeAfter ? ` on ${formatDate(purgeAfter)}` : ' within 30 days'}.
        </p>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </div>
      <div className={`${styles.footer} ${styles.stackedFooter}`}>
        <button type="button" className={styles.primary} onClick={() => void restore()} disabled={busy !== null} autoFocus>
          {busy === 'restore' ? 'Restoring…' : 'Restore my account'}
        </button>
        <button
          type="button"
          className={styles.secondary}
          disabled={busy !== null}
          onClick={() => {
            setBusy('leave');
            void onKeepDeleted();
          }}
        >
          {busy === 'leave' ? 'Signing out…' : 'Keep it deleted and sign out'}
        </button>
      </div>
    </dialog>
  );
}
