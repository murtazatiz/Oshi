import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SignInForm } from './SignInForm';
import styles from './sign-in.module.css';

export const metadata: Metadata = { title: 'Sign in' };

export default function SignInPage() {
  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <p className={styles.wordmark}>Oshi</p>
        <h1 className={styles.title}>Welcome back</h1>
        <p className={styles.subtitle}>Your content. Organised. Revisited.</p>
        <Suspense fallback={null}>
          <SignInForm />
        </Suspense>
        <p className={styles.footnote}>
          New to Oshi? Create your account in the Oshi phone app for now. Web sign-up is coming soon.
        </p>
      </div>
    </main>
  );
}
