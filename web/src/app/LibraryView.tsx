'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CategorySidebar } from '@/components/CategorySidebar';
import { SaveCard } from '@/components/SaveCard';
import { api, ApiError } from '@/lib/api';
import { getSupabase } from '@/lib/supabase/client';
import type { Category, ListCategoriesResponse, ListSavesResponse, Save } from '@/lib/types';
import styles from './library.module.css';

type LoadState = 'loading' | 'ready' | 'error';

/**
 * The Library. Same model as the phone (ADR-0001): fetch every Save once
 * (limit 500) and filter in memory, so switching Category costs no request.
 * The list is only replaced when a fetch succeeds, never cleared before
 * (ADR-0002) — stale cards beat a blank screen.
 */
export function LibraryView() {
  const router = useRouter();
  const [saves, setSaves] = useState<Save[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const load = useCallback(async (signal?: AbortSignal): Promise<void> => {
    try {
      const [savesRes, categoriesRes] = await Promise.all([
        api<ListSavesResponse>('/saves', { query: { sort: 'ai_recommended', limit: 500 }, ...(signal ? { signal } : {}) }),
        api<ListCategoriesResponse>('/categories', signal ? { signal } : {}),
      ]);
      setSaves(savesRes.saves);
      setCategories(categoriesRes.categories);
      setLoadState('ready');
      setErrorMessage(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setErrorMessage(err instanceof ApiError ? err.message : 'Something went wrong loading your Library.');
      setLoadState((prev) => (prev === 'ready' ? 'ready' : 'error'));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    void getSupabase()
      .auth.getUser()
      .then(({ data }) => setEmail(data.user?.email ?? null));
    return () => controller.abort();
  }, [load]);

  // If the active Category disappears (deleted elsewhere), fall back to All saves.
  useEffect(() => {
    if (activeCategoryId && !categories.some((c) => c.id === activeCategoryId)) {
      setActiveCategoryId(null);
    }
  }, [categories, activeCategoryId]);

  const visibleSaves = useMemo(
    () => (activeCategoryId ? saves.filter((s) => s.category?.id === activeCategoryId) : saves),
    [saves, activeCategoryId],
  );
  const activeCategory = categories.find((c) => c.id === activeCategoryId) ?? null;

  async function handleSignOut(): Promise<void> {
    setIsSigningOut(true);
    await getSupabase().auth.signOut();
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

      <aside className={styles.sidebar}>
        <CategorySidebar
          categories={categories}
          totalSaves={saves.length}
          activeCategoryId={activeCategoryId}
          onSelect={setActiveCategoryId}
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
            <button type="button" className={styles.primaryButton} onClick={() => { setLoadState('loading'); void load(); }}>
              Try again
            </button>
          </div>
        )}

        {loadState === 'ready' && visibleSaves.length === 0 && (
          <div className={styles.empty}>
            {saves.length === 0 ? (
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
