'use client';

import { useSyncExternalStore } from 'react';
import { QrCode } from '@/components/QrCode';
import { appStoreUrl, playStoreUrl } from '@/lib/env';
import type { Profile } from '@/lib/types';
import styles from './settings.module.css';

const noSubscription = (): (() => void) => () => {};

/** Where reminders go, and a QR code that opens the phone app's store page (#18). */
export function GetTheAppCard({ profile }: { profile: Profile }) {
  // The page's own address, known only in the browser.
  const origin = useSyncExternalStore(
    noSubscription,
    () => window.location.origin,
    () => null,
  );
  const appStore = appStoreUrl();
  const playStore = playStoreUrl();

  const isBlockedOnPhone = profile.has_push_token && profile.notification_permission === 'denied';
  const title = !profile.has_push_token
    ? 'Reminders arrive in the Oshi phone app'
    : isBlockedOnPhone
      ? 'Notifications are off on your phone'
      : 'Reminders arrive on your phone';
  const text = !profile.has_push_token
    ? 'They come as phone notifications, and no phone has turned them on for this account yet. Get the app, sign in with this account and allow notifications.'
    : isBlockedOnPhone
      ? 'Your reminders are set, but your phone isn’t letting Oshi send notifications. Turn them on in your phone’s Settings, under Oshi.'
      : 'Oshi sends them as notifications to the phone app. Change them here or there: both apps share the same settings.';

  return (
    <div className={styles.appCard}>
      <div className={styles.appCardBody}>
        <p className={styles.rowTitle}>{title}</p>
        <p className={styles.rowText}>{text}</p>
        {appStore || playStore ? (
          <p className={styles.storeLinks}>
            {appStore && (
              <a className={styles.storeLink} href={appStore} target="_blank" rel="noopener noreferrer">
                App Store
              </a>
            )}
            {playStore && (
              <a className={styles.storeLink} href={playStore} target="_blank" rel="noopener noreferrer">
                Google Play
              </a>
            )}
          </p>
        ) : (
          <p className={styles.hint}>Coming soon to the App Store and Google Play.</p>
        )}
      </div>
      {origin && (
        <figure className={styles.qrBox}>
          <QrCode value={`${origin}/get-the-app`} label="QR code that opens the Oshi phone app's download page" />
          <figcaption className={styles.caption}>Scan with your phone&apos;s camera</figcaption>
        </figure>
      )}
    </div>
  );
}
