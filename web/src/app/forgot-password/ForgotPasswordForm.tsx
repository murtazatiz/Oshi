'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import styles from '../sign-in/sign-in.module.css';

/**
 * "Forgot password" on the web (#19): POST /auth/reset-password with
 * app: 'web', so the email's link opens the web app's reset page. The server
 * answers the same whether or not the email has an account, and so does this.
 */
export function ForgotPasswordForm() {
  const searchParams = useSearchParams();
  const [email, setEmail] = useState(searchParams.get('email') ?? '');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const trimmed = email.trim();
  const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (isSubmitting) return;
    if (!looksLikeEmail) {
      setErrorMessage('Enter the email address you sign in with.');
      return;
    }
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      await api('/auth/reset-password', { method: 'POST', body: { email: trimmed, app: 'web' } });
      setSentTo(trimmed);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError && err.isNetworkError
          ? "Couldn't reach Oshi. Check your connection and try again."
          : "Couldn't send the email. Please try again.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  if (sentTo) {
    return (
      <div className={styles.form} role="status">
        <h1 className={styles.title}>Check your email</h1>
        <p className={styles.subtitle}>
          If <strong>{sentTo}</strong> has an Oshi account, we&apos;ve sent it a link to choose a new password. It
          can take a minute to arrive; check your spam folder too.
        </p>
        <Link className={`${styles.textLink} ${styles.centeredLink}`} href="/sign-in">
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <>
      <h1 className={styles.title}>Forgot your password?</h1>
      <p className={styles.subtitle}>Enter your email and we&apos;ll send you a link to choose a new one.</p>
      <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
        {errorMessage && (
          <p className={styles.error} role="alert">
            {errorMessage}
          </p>
        )}
        <label className={styles.label}>
          Email
          <input
            className={styles.input}
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoFocus
          />
        </label>
        <button className={styles.submit} type="submit" disabled={isSubmitting || trimmed === ''}>
          {isSubmitting ? 'Sending…' : 'Send reset link'}
        </button>
        <Link className={`${styles.textLink} ${styles.centeredLink}`} href="/sign-in">
          Back to sign in
        </Link>
      </form>
    </>
  );
}
