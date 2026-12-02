'use client';

import { useEffect, useId, useRef, useState } from 'react';
import styles from './CategoryDialogs.module.css';

const CONFIRM_WORD = 'DELETE';

interface DeleteAccountDialogProps {
  isOnline: boolean;
  /** Resolves with an error message, or null once the account is scheduled for deletion. */
  onConfirm: () => Promise<string | null>;
  onClose: () => void;
}

/**
 * Deleting the account from the web (#19), with the phone's two safeguards in
 * one step: what happens is spelled out, and DELETE must be typed. The
 * account is removed after 30 days; signing in before then offers a restore.
 */
export function DeleteAccountDialog({ isOnline, onConfirm, onClose }: DeleteAccountDialogProps) {
  const ids = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canDelete = typed.trim() === CONFIRM_WORD && isOnline && !isBusy;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!canDelete) return;
    setIsBusy(true);
    setError(null);
    const message = await onConfirm();
    // On success the page moves on to sign-in; only a failure stays here.
    if (message) {
      setError(message);
      setIsBusy(false);
    }
  }

  return (
    <dialog
      ref={ref}
      className={`${styles.dialog} ${styles.small}`}
      aria-labelledby={`${ids}-title`}
      aria-describedby={`${ids}-text`}
      onCancel={(event) => {
        if (isBusy) event.preventDefault();
      }}
      onClose={onClose}
    >
      <div className={styles.header}>
        <h2 id={`${ids}-title`} className={styles.title}>
          Delete your account?
        </h2>
      </div>
      <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
        <div className={styles.body}>
          <ul id={`${ids}-text`} className={styles.confirmList}>
            <li>You&apos;ll be signed out here and in the phone app.</li>
            <li>Your Saves and Categories are kept for 30 days, then deleted for good.</li>
            <li>Sign in within those 30 days, in either app, to restore everything.</li>
          </ul>
          <label className={styles.field}>
            <span className={styles.label}>
              Type <strong>{CONFIRM_WORD}</strong> to confirm
            </span>
            <input
              className={styles.input}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              data-first-field=""
              autoFocus
            />
          </label>
          {!isOnline && <p className={styles.offline}>You&apos;re offline. Try again once you&apos;re back online.</p>}
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
        </div>
        <div className={styles.footer}>
          <button type="button" className={styles.secondary} onClick={onClose} disabled={isBusy}>
            Cancel
          </button>
          <button type="submit" className={styles.danger} disabled={!canDelete}>
            {isBusy ? 'Deleting…' : 'Delete account'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
