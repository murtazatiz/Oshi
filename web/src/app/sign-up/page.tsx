import type { Metadata } from 'next';
import Link from 'next/link';
import { PhoneAppBanner } from '@/components/GetTheApp';
import styles from '../sign-in/sign-in.module.css';
import { SignUpForm } from './SignUpForm';

export const metadata: Metadata = { title: 'Create your account' };

export default function SignUpPage() {
  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <PhoneAppBanner className={styles.banner} />
        <p className={styles.wordmark}>Oshi</p>
        <h1 className={styles.title}>Create your account</h1>
        <p className={styles.subtitle}>7-day free Pro trial included. Your Library works here and in the phone app.</p>
        <SignUpForm />
        <p className={styles.footnote}>
          Already have an account?{' '}
          <Link className={styles.inlineLink} href="/sign-in">
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
