'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { passwordProblem } from '@/lib/passwordRules';
import { getSupabase } from '@/lib/supabase/client';
import styles from '../sign-in/sign-in.module.css';

/**
 * Where a reset email asked for on the web lands (#19). The link comes in one
 * of two shapes, depending on the Supabase email template:
 *  - ?token=<token_hash> (the template the phone's oshi://auth/reset link
 *    needs): the new password goes to POST /auth/update-password, as on the phone.
 *  - #access_token=…&refresh_token=…&type=recovery (Supabase's default
 *    template): those sign this browser in, and the password is changed
 *    through Supabase directly.
 * Either way the new password works in both apps.
 */
type ResetLink =
  | { kind: 'checking' }
  | { kind: 'token'; token: string }
  | { kind: 'session'; accessToken: string; refreshToken: string }
  | { kind: 'broken'; isExpired: boolean };

type Done = 'sign-in' | 'signed-in';

function readLink(): ResetLink {
  const url = new URL(window.location.href);
  const hash = new URLSearchParams(url.hash.slice(1));
  if (hash.get('error') || hash.get('error_code') || url.searchParams.get('error')) {
    return { kind: 'broken', isExpired: true };
  }
  const token = url.searchParams.get('token');
  if (token) return { kind: 'token', token };
  const accessToken = hash.get('access_token');
  const refreshToken = hash.get('refresh_token');
  if (accessToken && refreshToken && (hash.get('type') ?? 'recovery') === 'recovery') {
    return { kind: 'session', accessToken, refreshToken };
  }
  return { kind: 'broken', isExpired: false };
}

export function ResetPasswordForm() {
  const ids = useId();
  const [link, setLink] = useState<ResetLink>({ kind: 'checking' });
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [hasTried, setHasTried] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  // Read once: the address is cleaned straight after, so a second read
  // (React runs effects twice in development) would find nothing.
  const firstRead = useRef<ResetLink | null>(null);

  useEffect(() => {
    firstRead.current ??= readLink();
    setLink(firstRead.current);
    // Sign-in tokens in the address would stay in history: take them out now.
    if (window.location.hash) window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }, []);

  const problem = passwordProblem(password);
  const mismatch = confirm !== '' && confirm !== password ? 'The two passwords don’t match.' : null;
  const shownProblem = hasTried || password.length >= 8 ? problem : null;
  const shownMismatch = mismatch && (hasTried || confirm.length >= password.length) ? mismatch : null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setHasTried(true);
    if (isSubmitting || problem || confirm !== password) return;
    if (link.kind !== 'token' && link.kind !== 'session') return;
    setIsSubmitting(true);
    setErrorMessage(null);

    if (link.kind === 'token') {
      try {
        await api('/auth/update-password', { method: 'POST', body: { token: link.token, new_password: password } });
        setDone('sign-in');
      } catch (err) {
        if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && /link/i.test(err.message)) {
          setLink({ kind: 'broken', isExpired: true });
        } else {
          setErrorMessage(
            err instanceof ApiError && err.isNetworkError
              ? "Couldn't reach Oshi. Check your connection and try again."
              : "Couldn't change your password. Please try again.",
          );
        }
      }
      setIsSubmitting(false);
      return;
    }

    const supabase = getSupabase();
    const { error: sessionError } = await supabase.auth.setSession({
      access_token: link.accessToken,
      refresh_token: link.refreshToken,
    });
    if (sessionError) {
      setIsSubmitting(false);
      setLink({ kind: 'broken', isExpired: true });
      return;
    }
    const { error } = await supabase.auth.updateUser({ password });
    setIsSubmitting(false);
    if (!error) {
      setDone('signed-in');
      return;
    }
    setErrorMessage(
      error.code === 'same_password'
        ? 'That’s your current password. Choose a new one.'
        : error.code === 'weak_password'
          ? 'That password is too easy to guess. Choose a stronger one.'
          : "Couldn't change your password. Please try again.",
    );
  }

  if (done) {
    return (
      <div className={styles.form} role="status">
        <h1 className={styles.title}>Password changed</h1>
        <p className={styles.subtitle}>
          {done === 'signed-in'
            ? 'You’re signed in. Use your new password next time, here and in the phone app.'
            : 'Sign in with your new password, here or in the phone app.'}
        </p>
        {/* A full page load, so the new session cookie is read */}
        <a className={styles.submit} href={done === 'signed-in' ? '/' : '/sign-in'} data-button-link="">
          {done === 'signed-in' ? 'Go to your Library' : 'Sign in'}
        </a>
      </div>
    );
  }

  if (link.kind === 'checking') return <p className={styles.subtitle}>Checking your link…</p>;

  if (link.kind === 'broken') {
    return (
      <div className={styles.form} role="alert">
        <h1 className={styles.title}>{link.isExpired ? 'This link has expired' : 'This link doesn’t work'}</h1>
        <p className={styles.subtitle}>
          {link.isExpired
            ? 'Reset links work once, for a limited time. Ask for a new one and use the newest email.'
            : 'Open the link from your reset email again, or ask for a new one.'}
        </p>
        <Link className={styles.submit} href="/forgot-password" data-button-link="">
          Send a new link
        </Link>
        <Link className={`${styles.textLink} ${styles.centeredLink}`} href="/sign-in">
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <>
      <h1 className={styles.title}>Choose a new password</h1>
      <p className={styles.subtitle}>It works in the web app and the phone app.</p>
      <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
        {errorMessage && (
          <p className={styles.error} role="alert">
            {errorMessage}
          </p>
        )}
        <label className={styles.label}>
          New password
          <input
            className={styles.input}
            type="password"
            name="new-password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={shownProblem ? true : undefined}
            aria-describedby={`${ids}-rule`}
            autoFocus
          />
          <span id={`${ids}-rule`} className={shownProblem ? styles.fieldError : styles.hint}>
            {shownProblem ?? 'At least 8 characters, with at least one number.'}
          </span>
        </label>
        <label className={styles.label}>
          Type it again
          <input
            className={styles.input}
            type="password"
            name="confirm-password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            aria-invalid={shownMismatch ? true : undefined}
            aria-describedby={shownMismatch ? `${ids}-match` : undefined}
          />
          {shownMismatch && (
            <span id={`${ids}-match`} className={styles.fieldError}>
              {shownMismatch}
            </span>
          )}
        </label>
        <button className={styles.submit} type="submit" disabled={isSubmitting || password === '' || confirm === ''}>
          {isSubmitting ? 'Saving…' : 'Change password'}
        </button>
      </form>
    </>
  );
}
