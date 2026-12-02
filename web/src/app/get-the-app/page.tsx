import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { appStoreUrl, playStoreUrl } from '@/lib/env';
import styles from './get-the-app.module.css';

export const metadata: Metadata = { title: 'Get the phone app' };

/**
 * Where the QR code in Settings leads (#18). Anyone may open it, signed in or
 * not. A phone goes straight to its store once the app is listed there;
 * anything else sees the store links, or a "coming soon" note until then.
 */
export default async function GetTheAppPage() {
  const userAgent = (await headers()).get('user-agent') ?? '';
  const appStore = appStoreUrl();
  const playStore = playStoreUrl();

  if (appStore && /iPhone|iPad|iPod/i.test(userAgent)) redirect(appStore);
  if (playStore && /Android/i.test(userAgent)) redirect(playStore);

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <p className={styles.wordmark}>Oshi</p>
        <h1 className={styles.title}>Get the Oshi phone app</h1>
        <p className={styles.text}>
          Share links into Oshi from any app, and get your reminders as notifications. Sign in with the same
          account you use on the web, and everything is already there.
        </p>
        {appStore || playStore ? (
          <div className={styles.links}>
            {appStore && (
              <a className={styles.storeLink} href={appStore}>
                Download on the App Store
              </a>
            )}
            {playStore && (
              <a className={styles.storeLink} href={playStore}>
                Get it on Google Play
              </a>
            )}
          </div>
        ) : (
          <p className={styles.soon}>Coming soon to the App Store and Google Play.</p>
        )}
      </div>
    </main>
  );
}
