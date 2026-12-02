'use client';

import { useState, useSyncExternalStore } from 'react';
import { QrCode } from '@/components/QrCode';
import { appStoreUrl, playStoreUrl } from '@/lib/env';
import styles from './GetTheApp.module.css';

/**
 * "Get the Oshi phone app", in one place (#18, #24): the store links, the QR
 * code, and the banner on phone-sized browsers. Settings, the last onboarding
 * step and the banner all use these, so they always agree.
 */

/** Where a phone should go for the app: /get-the-app sends it on to its store once the app is listed. */
export const GET_THE_APP_PATH = '/get-the-app';

const noSubscription = (): (() => void) => () => {};

/** The QR code's target: this site's /get-the-app. Known only in the browser (null on the server). */
function useGetTheAppAddress(): string | null {
  const origin = useSyncExternalStore(
    noSubscription,
    () => window.location.origin,
    () => null,
  );
  return origin && `${origin}${GET_THE_APP_PATH}`;
}

/** App Store and Google Play buttons, or "coming soon" until neither is set. */
export function StoreLinks({ size = 'small' }: { size?: 'small' | 'large' }) {
  const appStore = appStoreUrl();
  const playStore = playStoreUrl();
  if (!appStore && !playStore) {
    return <p className={styles.soon}>Coming soon to the App Store and Google Play.</p>;
  }
  return (
    <p className={styles.storeLinks} data-size={size}>
      {appStore && (
        <a className={styles.storeLink} href={appStore} target="_blank" rel="noopener noreferrer">
          {size === 'large' ? 'Download on the App Store' : 'App Store'}
        </a>
      )}
      {playStore && (
        <a className={styles.storeLink} href={playStore} target="_blank" rel="noopener noreferrer">
          {size === 'large' ? 'Get it on Google Play' : 'Google Play'}
        </a>
      )}
    </p>
  );
}

/** A QR code a phone camera opens /get-the-app with. Nothing until the page knows its own address. */
export function AppQrCode({ className }: { className?: string }) {
  const address = useGetTheAppAddress();
  if (!address) return null;
  return (
    <figure className={`${styles.qrBox} ${className ?? ''}`}>
      <QrCode value={address} label="QR code that opens the Oshi phone app's download page" />
      <figcaption className={styles.caption}>Scan with your phone&apos;s camera</figcaption>
    </figure>
  );
}

// ── The banner on phone-sized browsers (#24, PRD #8 story 91) ──────────────

const DISMISSED_KEY = 'oshi.phoneAppBanner.dismissed';

function isDismissedHere(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function subscribeToStorage(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  return () => window.removeEventListener('storage', onChange);
}

/**
 * Suggests the phone app on a browser narrower than a tablet (below 768px;
 * CSS decides, so it never flashes on a computer). The page keeps working
 * underneath. Hidden for good in this browser once closed.
 */
export function PhoneAppBanner({ className }: { className?: string }) {
  // Shown in the first paint (most people haven't closed it), so the page doesn't
  // jump when it appears; a browser that closed it drops it as the page starts.
  const wasDismissed = useSyncExternalStore(subscribeToStorage, isDismissedHere, () => false);
  const [isClosed, setIsClosed] = useState(false);
  if (wasDismissed || isClosed) return null;

  function close(): void {
    setIsClosed(true);
    try {
      window.localStorage.setItem(DISMISSED_KEY, '1');
    } catch {
      // Not remembered: it comes back on the next visit.
    }
  }

  return (
    <aside className={`${styles.banner} ${className ?? ''}`} aria-label="The Oshi phone app">
      <div className={styles.bannerInner}>
        <span className={styles.bannerIcon} aria-hidden="true">
          📱
        </span>
        <p className={styles.bannerText}>
          <strong>Oshi works best in the phone app.</strong> Save from any app&apos;s Share button, and get your
          reminders.
        </p>
        <a className={styles.bannerLink} href={GET_THE_APP_PATH}>
          Get the app
        </a>
        <button type="button" className={styles.bannerClose} onClick={close} aria-label="Hide the phone app suggestion">
          <span aria-hidden="true">×</span>
        </button>
      </div>
    </aside>
  );
}
