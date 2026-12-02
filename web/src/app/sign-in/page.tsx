import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { PhoneAppBanner } from '@/components/GetTheApp';
import { SignInForm } from './SignInForm';
import styles from './sign-in.module.css';

export const metadata: Metadata = { title: 'Sign in' };

export default function SignInPage() {
  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <PhoneAppBanner className={styles.banner} />
        <p className={styles.wordmark}>Oshi</p>
        <h1 className={styles.title}>Welcome back</h1>
        <p className={styles.subtitle}>Your content. Organised. Revisited.</p>
        <Suspense fallback={null}>
          <SignInForm />
        </Suspense>
        <p className={styles.footnote}>
          New to Oshi?{' '}
          <Link className={styles.inlineLink} href="/sign-up">
            Create an account
          </Link>
        </p>
      </div>
    </main>
  );
}
