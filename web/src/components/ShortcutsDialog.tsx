'use client';

import { useEffect, useId, useRef } from 'react';
import { SHORTCUTS } from '@/lib/useLibraryShortcuts';
import dialogStyles from './CategoryDialogs.module.css';
import styles from './ShortcutsDialog.module.css';

/** The keyboard shortcuts, opened with "?" or the Shortcuts button (#22). Esc or × closes it. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const ids = useId();
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      className={`${dialogStyles.dialog} ${dialogStyles.small}`}
      aria-labelledby={`${ids}-title`}
      onClose={onClose}
      // A click on the backdrop (outside the frame) closes it too.
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={dialogStyles.header}>
        <h2 id={`${ids}-title`} className={dialogStyles.title}>
          Keyboard shortcuts
        </h2>
        <button type="button" className={dialogStyles.close} onClick={onClose} aria-label="Close" autoFocus>
          ×
        </button>
      </div>
      <div className={dialogStyles.body}>
        <dl className={styles.list}>
          {SHORTCUTS.map((shortcut) => (
            <div key={shortcut.label} className={styles.row}>
              <dt className={styles.keys}>
                {shortcut.keys.map((key, i) => (
                  <span key={key}>
                    {i > 0 && <span className={styles.or}>or</span>}
                    <kbd className={styles.kbd}>{key}</kbd>
                  </span>
                ))}
              </dt>
              <dd className={styles.label}>{shortcut.label}</dd>
            </div>
          ))}
        </dl>
        <p className={styles.tip}>
          With the mouse: <kbd className={styles.kbd}>Shift</kbd>-click ticks every Save between two, and{' '}
          <kbd className={styles.kbd}>Ctrl</kbd> or <kbd className={styles.kbd}>⌘</kbd>-click ticks one without
          opening it. Arrow keys move between Saves too.
        </p>
      </div>
    </dialog>
  );
}
