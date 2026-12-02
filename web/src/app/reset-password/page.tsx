import type { Metadata } from 'next';
import styles from '../sign-in/sign-in.module.css';
import { ResetPasswordForm } from './ResetPasswordForm';

export const metadata: Metadata = { title: 'Choose a new password' };

export default function ResetPasswordPage() {
  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <p className={styles.wordmark}>Oshi</p>
        <ResetPasswordForm />
      </div>
    </main>
  );
}
