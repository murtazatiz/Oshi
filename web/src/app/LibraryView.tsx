'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { CategorySidebar } from '@/components/CategorySidebar';
import { SaveCard } from '@/components/SaveCard';
import { selectVisibleSaves, useLibraryStore } from '@/lib/libraryStore';
import { startLiveUpdates } from '@/lib/realtime';
import { getSupabase } from '@/lib/supabase/client';
import styles from './library.module.css';

/**
 * The Library. Same model as the phone (ADR-0001): fetch every Save once
 * (limit 500) and filter in memory, so switching Category costs no request.
 * The list is only replaced when a fetch succeeds, never cleared before
 * (ADR-0002) — stale cards beat a blank screen. Changes made anywhere else
 * arrive live (lib/realtime.ts, API contract §8).
 */
export function LibraryView() {
  const router = useRouter();
  const { allSaves, categories, activeCategoryId, loadState, errorMessage, isOnline } = useLibraryStore(
    useShallow((s) => ({
      allSaves: s.allSaves,
      categories: s.categories,
      activeCategoryId: s.activeCategoryId,
      loadState: s.loadState,
      errorMessage: s.errorMessage,
      isOnline: s.isOnline,
    })),
  );
  const { load, setActiveCategory, reset } = useLibraryStore(
    useShallow((s) => ({ load: s.load, setActiveCategory: s.setActiveCategory, reset: s.reset })),
  );
  const [email, setEmail] = useState<string | null>(null);
  const [isSigningOut, setIsSigningOut] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let stopLiveUpdates: (() => void) | null = null;
    void load({ signal: controller.signal });
    void getSupabase()
      .auth.getUser()
      .then(({ data }) => {
        if (controller.signal.aborted || !data.user) return;
        setEmail(data.user.email ?? null);
        stopLiveUpdates = startLiveUpdates(data.user.id);
      });
    return () => {
      controller.abort();
      stopLiveUpdates?.();
    };
  }, [load]);

  const visibleSaves = useMemo(
    () => selectVisibleSaves({ allSaves, activeCategoryId }),
    [allSaves, activeCategoryId],
  );
  const activeCategory = categories.find((c) => c.id === activeCategoryId) ?? null;

  async function handleSignOut(): Promise<void> {
    setIsSigningOut(true);
    const supabase = getSupabase();
    await supabase.auth.signOut();
    // Removing the channel (on unmount) stops events; this closes the socket too.
    void supabase.realtime.disconnect();
    reset();
    router.replace('/sign-in');
    router.refresh();
  }

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <p className={styles.wordmark}>Oshi</p>
        <div className={styles.account}>
          {email && <span className={styles.email}>{email}</span>}
          <button type="button" className={styles.signOut} onClick={() => void handleSignOut()} disabled={isSigningOut}>
            {isSigningOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>

      {!isOnline && (
        <p className={styles.offlineBanner} role="status">
          You&apos;re offline. Your Library will catch up when you&apos;re back online.
        </p>
      )}

      <aside className={styles.sidebar}>
        <CategorySidebar
          categories={categories}
          totalSaves={allSaves.length}
          activeCategoryId={activeCategoryId}
          onSelect={setActiveCategory}
        />
      </aside>

      <main className={styles.main}>
        <h1 className={styles.heading}>
          {activeCategory ? (
            <>
              <span aria-hidden="true">{activeCategory.emoji || '📁'}</span> {activeCategory.name}
            </>
          ) : (
            'All saves'
          )}
        </h1>

        {loadState === 'ready' && errorMessage && (
          <p className={styles.inlineError} role="status">
            {errorMessage}{' '}
            <button type="button" className={styles.linkButton} onClick={() => void load()}>
              Try again
            </button>
          </p>
        )}

        {loadState === 'loading' && <SkeletonGrid />}

        {loadState === 'error' && (
          <div className={styles.empty} role="alert">
            <p className={styles.emptyTitle}>We couldn&apos;t load your Library</p>
            <p className={styles.emptyText}>{errorMessage}</p>
            <button type="button" className={styles.primaryButton} onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}

        {loadState === 'ready' && visibleSaves.length === 0 && (
          <div className={styles.empty}>
            {allSaves.length === 0 ? (
              <>
                <p className={styles.emptyTitle}>No saves yet</p>
                <p className={styles.emptyText}>
                  Share a link into the Oshi phone app and it will appear here, sorted by AI.
                </p>
              </>
            ) : (
              <>
                <p className={styles.emptyTitle}>Nothing in {activeCategory?.name ?? 'this Category'} yet</p>
                <p className={styles.emptyText}>Saves the AI sorts into this Category will show up here.</p>
              </>
            )}
          </div>
        )}

        {loadState === 'ready' && visibleSaves.length > 0 && (
          <ul className={styles.grid}>
            {visibleSaves.map((save) => (
              <li key={save.id}>
                <SaveCard save={save} />
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}

function SkeletonGrid() {
  return (
    <ul className={styles.grid} aria-label="Loading your Library">
      {Array.from({ length: 8 }, (_, i) => (
        <li key={i} className={styles.skeleton} />
      ))}
    </ul>
  );
}
