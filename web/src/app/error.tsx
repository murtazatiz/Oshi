'use client';

import { useEffect } from 'react';
import { reportError } from '@/lib/errorReporting';
import styles from './sign-in/sign-in.module.css';

/**
 * Shown when a page breaks unexpectedly (#21). The error goes to Sentry (the
 * error boundary catches it, so it never reaches the global handler), and the
 * person gets a way back instead of a blank screen.
 */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    reportError(error, { boundary: 'page' });
  }, [error]);

  return (
    <main className={styles.page}>
      <div className={styles.card} role="alert">
        <p className={styles.wordmark}>Oshi</p>
        <h1 className={styles.title}>Something went wrong</h1>
        <p className={styles.subtitle}>This page ran into a problem. Your Saves are safe. Try again, or go back to your Library.</p>
        <div className={styles.form}>
          <button type="button" className={styles.submit} onClick={() => retry()}>
            Try again
          </button>
          {/* A full page load: a fresh start is likelier to work than the same state again */}
          <a className={`${styles.textLink} ${styles.centeredLink}`} href="/">
            Go to your Library
          </a>
        </div>
      </div>
    </main>
  );
}
