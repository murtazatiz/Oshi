'use client';

import { useEffect } from 'react';
import type { Toast as ToastData } from '@/lib/libraryStore';
import styles from './Toast.module.css';

/** How long the undo offer stays, as on the phone's UndoToast. */
const UNDO_MS = 5_000;
const ERROR_MS = 6_000;

interface ToastProps {
  toast: ToastData;
  onUndo: () => void;
  onDismiss: () => void;
}

/** The message at the bottom of the Library: "Save deleted · Undo", or what went wrong. */
export function Toast({ toast, onUndo, onDismiss }: ToastProps) {
  useEffect(() => {
    const timer = setTimeout(onDismiss, toast.kind === 'undo' ? UNDO_MS : ERROR_MS);
    return () => clearTimeout(timer);
  }, [toast.id, toast.kind, onDismiss]);

  return (
    <div className={styles.toast} data-kind={toast.kind} role={toast.kind === 'error' ? 'alert' : 'status'}>
      <span className={styles.message}>{toast.message}</span>
      {toast.kind === 'undo' && (
        <button type="button" className={styles.action} onClick={onUndo}>
          Undo
        </button>
      )}
      <button type="button" className={styles.close} onClick={onDismiss} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
