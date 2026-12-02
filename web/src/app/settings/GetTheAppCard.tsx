'use client';

import { AppQrCode, StoreLinks } from '@/components/GetTheApp';
import type { Profile } from '@/lib/types';
import styles from './settings.module.css';

/** Where reminders go, and a QR code that opens the phone app's store page (#18). */
export function GetTheAppCard({ profile }: { profile: Profile }) {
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
        <div className={styles.storeLinksRow}>
          <StoreLinks />
        </div>
      </div>
      <AppQrCode className={styles.qrBox} />
    </div>
  );
}
