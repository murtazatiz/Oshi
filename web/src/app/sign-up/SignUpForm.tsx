'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState, type FormEvent } from 'react';
import analytics from '@/lib/analytics';
import { api, ApiError } from '@/lib/api';
import { markNewAccount } from '@/lib/onboarding';
import { passwordProblem } from '@/lib/passwordRules';
import { DEFAULT_LOCAL_TIME, localToUtcTimetz, REMINDER_DAYS } from '@/lib/reminderTime';
import { getSupabase } from '@/lib/supabase/client';
import type { SignupResponse } from '@/lib/types';
import styles from '../sign-in/sign-in.module.css';

/** The server's limit on display_name (backend/src/routes/auth.ts SignupSchema). */
const NAME_MAX_LENGTH = 100;

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

type Failure = { message: string; action?: 'sign-in' };

function failureFor(err: unknown): Failure {
  if (err instanceof ApiError) {
    if (err.status === 409) return { message: 'An account with this email already exists.', action: 'sign-in' };
    if (err.isNetworkError) return { message: "Couldn't reach Oshi. Check your connection and try again." };
    if (err.code === 'RATE_LIMITED') return { message: 'Too many attempts. Please wait a minute and try again.' };
    if (err.code === 'VALIDATION_ERROR') return { message: 'Check your name, email and password, then try again.' };
    // The account was made but no session came back (API contract §2).
    if (/sign in/i.test(err.message)) return { message: 'Your account is ready. Sign in to start.', action: 'sign-in' };
  }
  return { message: 'Sign-up failed. Please try again.' };
}

/**
 * Email sign-up on the web (#24): POST /auth/signup makes the account (the
 * same 11 Categories and 7-day Trial as the phone), its session is handed to
 * Supabase's cookie session, and onboarding starts at /welcome.
 */
export function SignUpForm() {
  const router = useRouter();
  const ids = useId();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [hasTried, setHasTried] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  const nameProblem =
    name.trim() === ''
      ? 'Enter your name.'
      : name.trim().length > NAME_MAX_LENGTH
        ? `Use ${NAME_MAX_LENGTH} characters or fewer.`
        : null;
  const emailProblem = isEmail(email) ? null : 'Enter a valid email address.';
  const passwordRule = passwordProblem(password);
  const mismatch = confirm !== password ? 'The two passwords don’t match.' : null;

  // Say what's wrong once they've tried, or once a field is clearly finished.
  const shownName = hasTried ? nameProblem : null;
  const shownEmail = hasTried ? emailProblem : null;
  const shownPassword = hasTried || password.length >= 8 ? passwordRule : null;
  const shownMismatch = mismatch && (hasTried || (confirm !== '' && confirm.length >= password.length)) ? mismatch : null;
  const hasProblem = Boolean(nameProblem || emailProblem || passwordRule || mismatch);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setHasTried(true);
    if (isSubmitting) return;
    if (hasProblem) {
      // The first field with a problem.
      const first = nameProblem ? nameRef : emailProblem ? emailRef : passwordRule ? passwordRef : confirmRef;
      first.current?.focus();
      return;
    }

    setIsSubmitting(true);
    setFailure(null);
    try {
      const res = await api<SignupResponse>('/auth/signup', {
        method: 'POST',
        body: { email: email.trim(), password, display_name: name.trim() },
      });
      const { error } = await getSupabase().auth.setSession({
        access_token: res.session.access_token,
        refresh_token: res.session.refresh_token,
      });
      if (error) {
        setFailure({ message: 'Your account is ready. Sign in to start.', action: 'sign-in' });
        setIsSubmitting(false);
        return;
      }

      // The phone's default reminder, 7 PM in this browser's time every day, until
      // the first step changes it: the server's own default is 7 PM in UTC.
      const defaultTime = localToUtcTimetz(DEFAULT_LOCAL_TIME);
      if (defaultTime) {
        void api('/notifications/settings', {
          method: 'PATCH',
          body: { reminder_time: defaultTime, reminder_days: REMINDER_DAYS.map((d) => d.value) },
        }).catch(() => {
          // Best effort: the first onboarding step sets it too.
        });
      }

      markNewAccount(res.user.id);
      analytics.accountCreated();
      analytics.onboardingStarted();
      router.replace('/welcome');
      router.refresh();
    } catch (err) {
      setFailure(failureFor(err));
      setIsSubmitting(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
      {failure && (
        <p className={styles.error} role="alert">
          {failure.message}{' '}
          {failure.action === 'sign-in' && (
            <Link className={styles.inlineLink} href="/sign-in">
              Sign in
            </Link>
          )}
        </p>
      )}

      <label className={styles.label}>
        Name
        <input
          ref={nameRef}
          className={styles.input}
          type="text"
          name="name"
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={NAME_MAX_LENGTH + 20}
          aria-invalid={shownName ? true : undefined}
          aria-describedby={shownName ? `${ids}-name` : undefined}
          required
          autoFocus
        />
        {shownName && (
          <span id={`${ids}-name`} className={styles.fieldError}>
            {shownName}
          </span>
        )}
      </label>

      <label className={styles.label}>
        Email
        <input
          ref={emailRef}
          className={styles.input}
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={shownEmail ? true : undefined}
          aria-describedby={shownEmail ? `${ids}-email` : undefined}
          required
        />
        {shownEmail && (
          <span id={`${ids}-email`} className={styles.fieldError}>
            {shownEmail}
          </span>
        )}
      </label>

      <label className={styles.label}>
        Password
        <input
          ref={passwordRef}
          className={styles.input}
          type="password"
          name="new-password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={shownPassword ? true : undefined}
          aria-describedby={`${ids}-rule`}
          required
        />
        <span id={`${ids}-rule`} className={shownPassword ? styles.fieldError : styles.hint}>
          {shownPassword ?? 'At least 8 characters, with at least one number.'}
        </span>
      </label>

      <label className={styles.label}>
        Type it again
        <input
          ref={confirmRef}
          className={styles.input}
          type="password"
          name="confirm-password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          aria-invalid={shownMismatch ? true : undefined}
          aria-describedby={shownMismatch ? `${ids}-match` : undefined}
          required
        />
        {shownMismatch && (
          <span id={`${ids}-match`} className={styles.fieldError}>
            {shownMismatch}
          </span>
        )}
      </label>

      <button className={styles.submit} type="submit" disabled={isSubmitting}>
        {isSubmitting ? 'Creating your account…' : 'Create account'}
      </button>

      {/* PRD §3.5.1, the phone's words */}
      <p className={styles.legal}>By creating an account you agree to our Terms of Service and Privacy Policy.</p>
    </form>
  );
}
