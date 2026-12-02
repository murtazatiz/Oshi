'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import analytics from '@/lib/analytics';
import { safeNextPath } from '@/lib/safeRedirect';
import { getSupabase } from '@/lib/supabase/client';
import styles from './sign-in.module.css';

/** Supabase's messages are technical; say the same thing the phone app says. */
function friendlyError(message: string): string {
  const lower = message.toLowerCase();
  if (lower.includes('invalid login credentials')) return 'Email or password is incorrect.';
  if (lower.includes('email not confirmed')) return 'Please confirm your email first. Check your inbox for the link.';
  if (lower.includes('rate limit') || lower.includes('too many')) return 'Too many attempts. Please wait a minute and try again.';
  if (lower.includes('fetch') || lower.includes('network')) return "Couldn't reach Oshi. Check your connection and try again.";
  return 'Sign-in failed. Please try again.';
}

/** Messages another page leaves for sign-in (?notice=…, #19). */
const NOTICES: Record<string, string> = {
  deleted:
    'Your account will be deleted in 30 days. Changed your mind? Sign in before then and you can restore it.',
};

export function SignInForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const canSubmit = email.trim().length > 0 && password.length > 0 && !isSubmitting;
  const notice = NOTICES[searchParams.get('notice') ?? ''] ?? null;
  const forgotHref = email.trim() ? `/forgot-password?email=${encodeURIComponent(email.trim())}` : '/forgot-password';

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!canSubmit) return;

    setIsSubmitting(true);
    setErrorMessage(null);

    const { error } = await getSupabase().auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (error) {
      setErrorMessage(friendlyError(error.message));
      setIsSubmitting(false);
      return;
    }

    analytics.accountSignedIn();
    router.replace(safeNextPath(searchParams.get('next')));
    router.refresh();
  }

  return (
    <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
      {notice && !errorMessage && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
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

      <label className={styles.label}>
        Password
        <input
          className={styles.input}
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </label>

      <Link className={styles.textLink} href={forgotHref}>
        Forgot password?
      </Link>

      <button className={styles.submit} type="submit" disabled={!canSubmit}>
        {isSubmitting ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
