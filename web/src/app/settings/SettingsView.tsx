'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useLibraryStore } from '@/lib/libraryStore';
import { resetPresence, startPresence } from '@/lib/presence';
import { startLiveUpdates } from '@/lib/realtime';
import { getSupabase } from '@/lib/supabase/client';
import { PlanSection } from './PlanSection';
import { PrivacySection } from './PrivacySection';
import { ProfileSection } from './ProfileSection';
import { ReminderSection } from './ReminderSection';
import styles from './settings.module.css';

/**
 * Settings on the web (#18): profile, reminders, plan and privacy. All of it
 * is Account data, read and written through the same API as the phone, so a
 * change here shows in the phone app too. Reminders themselves arrive on the
 * phone; this page says so and shows how to get the app.
 */
export function SettingsView() {
  const router = useRouter();
  const { profile, categories, isOnline } = useLibraryStore(
    useShallow((s) => ({ profile: s.profile, categories: s.categories, isOnline: s.isOnline })),
  );
  const { loadProfile, refreshCategories, reset } = useLibraryStore(
    useShallow((s) => ({ loadProfile: s.loadProfile, refreshCategories: s.refreshCategories, reset: s.reset })),
  );
  const [hasLoadFailed, setHasLoadFailed] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);

  async function loadAll(): Promise<void> {
    setHasLoadFailed(false);
    const [hasProfile] = await Promise.all([loadProfile(), refreshCategories()]);
    if (!hasProfile && !useLibraryStore.getState().profile) setHasLoadFailed(true);
  }

  useEffect(() => {
    let isActive = true;
    let stopLiveUpdates: (() => void) | null = null;
    const stopPresence = startPresence();
    void Promise.all([loadProfile(), refreshCategories()]).then(([hasProfile]) => {
      if (isActive && !hasProfile && !useLibraryStore.getState().profile) setHasLoadFailed(true);
    });
    void getSupabase()
      .auth.getUser()
      .then(({ data }) => {
        if (isActive && data.user) stopLiveUpdates = startLiveUpdates(data.user.id);
      });
    return () => {
      isActive = false;
      stopPresence();
      stopLiveUpdates?.();
    };
  }, [loadProfile, refreshCategories]);

  async function handleSignOut(): Promise<void> {
    setIsSigningOut(true);
    const supabase = getSupabase();
    await supabase.auth.signOut();
    void supabase.realtime.disconnect();
    reset();
    resetPresence();
    router.replace('/sign-in');
    router.refresh();
  }

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Link href="/" className={styles.wordmark}>
          Oshi
        </Link>
        <Link href="/" className={styles.backLink}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Library
        </Link>
      </header>

      <main className={styles.main}>
        <h1 className={styles.title}>Settings</h1>

        {!isOnline && (
          <p className={styles.offline} role="status">
            You&apos;re offline. Changes can be saved once you&apos;re back online.
          </p>
        )}

        {profile ? (
          <>
            <ProfileSection profile={profile} isOnline={isOnline} />
            <ReminderSection profile={profile} categories={categories} isOnline={isOnline} />
            <PlanSection profile={profile} categories={categories} />
            <PrivacySection profile={profile} isOnline={isOnline} />
            <section className={styles.section} aria-labelledby="settings-account">
              <h2 id="settings-account" className={styles.sectionTitle}>
                Account
              </h2>
              <div className={styles.row}>
                <div className={styles.rowBody}>
                  <p className={styles.rowTitle}>Signed in as</p>
                  <p className={styles.rowText}>{profile.email}</p>
                </div>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => void handleSignOut()}
                  disabled={isSigningOut}
                >
                  {isSigningOut ? 'Signing out…' : 'Sign out'}
                </button>
              </div>
            </section>
          </>
        ) : hasLoadFailed ? (
          <div className={styles.loadError} role="alert">
            <p className={styles.rowTitle}>We couldn&apos;t load your settings</p>
            <p className={styles.rowText}>Check your connection and try again.</p>
            <button type="button" className={styles.primaryButton} onClick={() => void loadAll()}>
              Try again
            </button>
          </div>
        ) : (
          <div className={styles.skeletonStack} aria-label="Loading your settings">
            <div className={styles.skeleton} />
            <div className={styles.skeleton} />
            <div className={styles.skeleton} />
          </div>
        )}
      </main>
    </div>
  );
}
