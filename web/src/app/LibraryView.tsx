'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { AccountRestorePrompt } from '@/components/AccountRestorePrompt';
import { AddLinksDialog } from '@/components/AddLinksDialog';
import { Avatar } from '@/components/Avatar';
import { CategoryFormDialog, DeleteCategoryDialog } from '@/components/CategoryDialogs';
import { CategorySidebar } from '@/components/CategorySidebar';
import { PhoneAppBanner } from '@/components/GetTheApp';
import { LibraryToolbar } from '@/components/LibraryToolbar';
import { MilestoneCelebration } from '@/components/MilestoneCelebration';
import { SaveCard } from '@/components/SaveCard';
import { SavePanel } from '@/components/SavePanel';
import { SelectionBar } from '@/components/SelectionBar';
import { ShortcutsDialog } from '@/components/ShortcutsDialog';
import { StreakBadge } from '@/components/StreakBadge';
import { Toast } from '@/components/Toast';
import type { ImportSummary } from '@/lib/addLinks';
import analytics from '@/lib/analytics';
import { categoriesLeft, DEFAULT_CATEGORY_EMOJI } from '@/lib/categoryRules';
import { hasActiveFilters } from '@/lib/libraryFilter';
import { hasProFeatures, selectVisibleSaves, useLibraryStore } from '@/lib/libraryStore';
import { FREE_MONTHLY_SAVE_LIMIT } from '@/lib/limits';
import { startPresence } from '@/lib/presence';
import { startLiveUpdates } from '@/lib/realtime';
import { signOutOfWeb } from '@/lib/session';
import { getSupabase } from '@/lib/supabase/client';
import { useLibraryShortcuts } from '@/lib/useLibraryShortcuts';
import styles from './library.module.css';

/**
 * The Library. Same model as the phone (ADR-0001): fetch every Save once
 * (limit 500) and filter in memory, so switching Category costs no request.
 * The list is only replaced when a fetch succeeds, never cleared before
 * (ADR-0002) — stale cards beat a blank screen. Changes made anywhere else
 * arrive live (lib/realtime.ts, API contract §8).
 *
 * Clicking a card opens the reading panel (#14). The open Save is kept in the
 * address as ?save=<id>, so a reload or a shared tab reopens it.
 *
 * Ticking cards brings up the selection bar for bulk actions, and keyboard
 * shortcuts cover the common moves; "?" lists them (#22).
 */
const SAVE_PARAM = 'save';

/** Which Category dialog is open (#17). */
type CategoryDialog = { kind: 'new' } | { kind: 'edit'; id: string } | { kind: 'delete'; id: string } | null;

export function LibraryView() {
  const router = useRouter();
  const {
    allSaves,
    categories,
    activeCategoryId,
    searchQuery,
    platformFilter,
    statusFilter,
    sort,
    viewMode,
    selectedSaveId,
    checkedIds,
    activeMilestone,
    profile,
    toast,
    loadState,
    errorMessage,
    isOnline,
  } = useLibraryStore(
    useShallow((s) => ({
      allSaves: s.allSaves,
      categories: s.categories,
      activeCategoryId: s.activeCategoryId,
      searchQuery: s.searchQuery,
      platformFilter: s.platformFilter,
      statusFilter: s.statusFilter,
      sort: s.sort,
      viewMode: s.viewMode,
      selectedSaveId: s.selectedSaveId,
      checkedIds: s.checkedIds,
      activeMilestone: s.activeMilestone,
      profile: s.profile,
      toast: s.toast,
      loadState: s.loadState,
      errorMessage: s.errorMessage,
      isOnline: s.isOnline,
    })),
  );
  const actions = useLibraryStore(
    useShallow((s) => ({
      load: s.load,
      loadProfile: s.loadProfile,
      setActiveCategory: s.setActiveCategory,
      selectSave: s.selectSave,
      setStatus: s.setStatus,
      moveToCategory: s.moveToCategory,
      saveNote: s.saveNote,
      deleteSave: s.deleteSave,
      undo: s.undo,
      toggleChecked: s.toggleChecked,
      checkAllVisible: s.checkAllVisible,
      clearChecked: s.clearChecked,
      bulkSetStatus: s.bulkSetStatus,
      bulkMove: s.bulkMove,
      bulkDelete: s.bulkDelete,
      clearMilestone: s.clearMilestone,
      retrySave: s.retrySave,
      dismissToast: s.dismissToast,
      addSave: s.addSave,
      showInfo: s.showInfo,
      refreshCategories: s.refreshCategories,
      setSearchQuery: s.setSearchQuery,
      setPlatformFilter: s.setPlatformFilter,
      setStatusFilter: s.setStatusFilter,
      clearFilters: s.clearFilters,
      setSort: s.setSort,
      setViewMode: s.setViewMode,
      restorePreferences: s.restorePreferences,
      createCategory: s.createCategory,
      editCategory: s.editCategory,
      deleteCategory: s.deleteCategory,
      moveCategory: s.moveCategory,
      restoreAccount: s.restoreAccount,
    })),
  );
  const { load, loadProfile, selectSave } = actions;
  const [email, setEmail] = useState<string | null>(null);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isSorting, setIsSorting] = useState(false);
  const [categoryDialog, setCategoryDialog] = useState<CategoryDialog>(null);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  /** The ?save= the page was opened with, applied once the Library has loaded. */
  const initialSaveParam = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    let stopLiveUpdates: (() => void) | null = null;
    // "Opened Oshi", so a phone reminder due soon is skipped (#18).
    const stopPresence = startPresence();
    // This browser's sort and view first, so the first load is already in the right order.
    actions.restorePreferences();
    void load({ signal: controller.signal });
    void loadProfile();
    void getSupabase()
      .auth.getUser()
      .then(({ data }) => {
        if (controller.signal.aborted || !data.user) return;
        setEmail(data.user.email ?? null);
        stopLiveUpdates = startLiveUpdates(data.user.id);
      });
    return () => {
      controller.abort();
      stopPresence();
      stopLiveUpdates?.();
    };
  }, [load, loadProfile, actions]);

  const selectedSave = selectedSaveId ? (allSaves.find((s) => s.id === selectedSaveId) ?? null) : null;

  // Open the Save named in the address, once its data is here.
  useEffect(() => {
    if (initialSaveParam.current === undefined) {
      initialSaveParam.current = new URLSearchParams(window.location.search).get(SAVE_PARAM);
    }
    if (loadState !== 'ready' || initialSaveParam.current === null) return;
    const id = initialSaveParam.current;
    initialSaveParam.current = null;
    if (allSaves.some((s) => s.id === id)) selectSave(id);
    else writeSaveParam(null);
  }, [loadState, allSaves, selectSave]);

  // library_viewed once per visit, when the first load lands (#21).
  const hasReportedView = useRef(false);
  useEffect(() => {
    if (loadState !== 'ready' || hasReportedView.current) return;
    hasReportedView.current = true;
    analytics.libraryViewed(allSaves.length);
  }, [loadState, allSaves.length]);

  // Keep the address in step with the panel (replace, so Back leaves the Library).
  useEffect(() => {
    if (initialSaveParam.current !== null) return; // Still waiting to apply it.
    writeSaveParam(selectedSaveId);
  }, [selectedSaveId]);

  // The open Save was deleted somewhere else: close the panel.
  useEffect(() => {
    if (selectedSaveId && loadState === 'ready' && !selectedSave) selectSave(null);
  }, [selectedSaveId, selectedSave, loadState, selectSave]);

  // ── Adding links (#15) ──────────────────────────────────────────────────
  const savedUrls = useMemo(() => new Set(allSaves.map((s) => s.url)), [allSaves]);
  const freeSavesLeft =
    profile && !hasProFeatures(profile)
      ? Math.max(0, FREE_MONTHLY_SAVE_LIMIT - profile.items_saved_this_month)
      : null;

  const handleAdded = useCallback(() => {
    setIsAddOpen(false);
    // New Saves start in "Other" at the top of All saves until the AI sorts them.
    actions.setActiveCategory(null);
    actions.showInfo("Saved. Oshi's AI is sorting it now.");
    void actions.refreshCategories();
  }, [actions]);

  const handleBatchFinished = useCallback(
    (summary: ImportSummary) => {
      if (summary.added > 0) actions.setActiveCategory(null);
      void actions.refreshCategories();
      void loadProfile(); // The server's count of this month's saves
    },
    [actions, loadProfile],
  );

  const openExistingSave = useCallback(
    (id: string) => {
      setIsAddOpen(false);
      selectSave(id);
    },
    [selectSave],
  );

  const closePanel = useCallback(() => {
    const id = useLibraryStore.getState().selectedSaveId;
    selectSave(null);
    // Back to the card it was opened from, for keyboard users.
    if (id) document.querySelector<HTMLButtonElement>(`[data-save-id="${CSS.escape(id)}"] [data-card-open]`)?.focus();
  }, [selectSave]);

  // ── Finding things (#16) ────────────────────────────────────────────────
  // The box updates as you type; the list follows a moment later, so typing
  // stays smooth with hundreds of Saves.
  const deferredQuery = useDeferredValue(searchQuery);
  const visibleSaves = useMemo(
    () => selectVisibleSaves({ allSaves, activeCategoryId, searchQuery: deferredQuery, platformFilter, statusFilter }),
    [allSaves, activeCategoryId, deferredQuery, platformFilter, statusFilter],
  );
  const activeCategory = categories.find((c) => c.id === activeCategoryId) ?? null;
  const isSearching = deferredQuery.trim() !== '';
  const isFiltering = hasActiveFilters({ platformFilter, statusFilter });
  const platformsInLibrary = useMemo(() => [...new Set(allSaves.map((s) => s.platform))], [allSaves]);

  // ── Many Saves at once, and shortcuts (#22) ─────────────────────────────
  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds]);
  // Only ticked Saves on screen count, and only they are acted on.
  const checkedCount = useMemo(
    () => (checkedSet.size === 0 ? 0 : visibleSaves.filter((s) => checkedSet.has(s.id)).length),
    [visibleSaves, checkedSet],
  );
  const isSelecting = checkedCount > 0;
  const { toggleChecked } = actions;
  const handleToggleCheck = useCallback(
    (id: string, range: boolean) => toggleChecked(id, { range }),
    [toggleChecked],
  );
  const showShortcuts = useCallback(() => setIsShortcutsOpen(true), []);
  useLibraryShortcuts({ isEnabled: loadState === 'ready', onShowHelp: showShortcuts });

  const handleSort = useCallback(
    async (next: typeof sort) => {
      setIsSorting(true);
      await actions.setSort(next);
      setIsSorting(false);
    },
    [actions],
  );

  // ── Managing Categories (#17) ───────────────────────────────────────────
  const categoriesLeftOnPlan = categoriesLeft(categories, profile);
  const dialogCategory =
    categoryDialog && categoryDialog.kind !== 'new' ? (categories.find((c) => c.id === categoryDialog.id) ?? null) : null;
  const isCategoryDialogStale = categoryDialog !== null && categoryDialog.kind !== 'new' && dialogCategory === null;

  // The Category was deleted on another device while its dialog was open.
  useEffect(() => {
    if (isCategoryDialogStale) setCategoryDialog(null);
  }, [isCategoryDialogStale]);

  async function handleSignOut(notice?: 'deleted'): Promise<void> {
    setIsSigningOut(true);
    // This browser only: the phone app stays signed in (#19).
    await signOutOfWeb({ everywhere: false });
    router.replace(notice ? `/sign-in?notice=${notice}` : '/sign-in');
    router.refresh();
  }

  return (
    <div
      className={styles.shell}
      data-panel-open={selectedSave ? true : undefined}
      data-selecting={isSelecting || undefined}
    >
      <header className={styles.header}>
        <p className={styles.wordmark}>Oshi</p>
        <div className={styles.account}>
          <StreakBadge count={profile?.streak_count ?? 0} />
          <button
            type="button"
            className={styles.addButton}
            onClick={() => setIsAddOpen(true)}
            disabled={loadState !== 'ready'}
          >
            <span aria-hidden="true">+</span> <span className={styles.addLabel}>Add links</span>
          </button>
          <Link href="/settings" className={styles.settingsLink}>
            <Avatar size="small" name={profile?.display_name || profile?.email || email || '?'} url={profile?.avatar_url} />
            <span className={styles.settingsLabel}>Settings</span>
          </Link>
          <button type="button" className={styles.signOut} onClick={() => void handleSignOut()} disabled={isSigningOut}>
            {isSigningOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>

      {/* Phone-sized browsers only (#24), and not for an account already using the phone app. */}
      {profile && !profile.has_push_token && <PhoneAppBanner className={styles.phoneAppBanner} />}

      <div className={styles.bottomStack}>
        {!isOnline && (
          <p className={styles.offlineBanner} role="status">
            You&apos;re offline. Your Library will catch up when you&apos;re back online.
          </p>
        )}
        {isSelecting && (
          <SelectionBar
            count={checkedCount}
            visibleCount={visibleSaves.length}
            categories={categories}
            isOnline={isOnline}
            onSelectAll={actions.checkAllVisible}
            onClear={actions.clearChecked}
            onDone={() => void actions.bulkSetStatus('done')}
            onSkip={() => void actions.bulkSetStatus('skipped')}
            onMove={(categoryId) => void actions.bulkMove(categoryId)}
            onDelete={() => void actions.bulkDelete()}
          />
        )}
        {toast && (
          <Toast key={toast.id} toast={toast} onUndo={() => void actions.undo()} onDismiss={actions.dismissToast} />
        )}
      </div>

      <aside className={styles.sidebar}>
        <CategorySidebar
          categories={categories}
          totalSaves={allSaves.length}
          activeCategoryId={activeCategoryId}
          onSelect={actions.setActiveCategory}
          canManage={isOnline && loadState === 'ready'}
          isAtCategoryLimit={categoriesLeftOnPlan === 0}
          onCreate={() => setCategoryDialog({ kind: 'new' })}
          onEdit={(category) => setCategoryDialog({ kind: 'edit', id: category.id })}
          onMove={(category, direction) => void actions.moveCategory(category.id, direction)}
          onDelete={(category) => setCategoryDialog({ kind: 'delete', id: category.id })}
        />
      </aside>

      <main className={styles.main}>
        <div className={styles.headingRow}>
          <h1 className={styles.heading}>
            {isSearching ? (
              <>Results for “{deferredQuery.trim()}”</>
            ) : activeCategory ? (
              <>
                <span aria-hidden="true">{activeCategory.emoji || '📁'}</span> {activeCategory.name}
              </>
            ) : (
              'All saves'
            )}
          </h1>
          {loadState === 'ready' && allSaves.length > 0 && (
            <div className={styles.headingMeta}>
              <p className={styles.resultCount} role="status">
                {visibleSaves.length === 1 ? '1 save' : `${visibleSaves.length} saves`}
                {isSearching && ' in every Category'}
              </p>
              <button
                type="button"
                className={styles.shortcutsButton}
                onClick={showShortcuts}
                title="Keyboard shortcuts (?)"
              >
                <KeyboardIcon /> Shortcuts
              </button>
            </div>
          )}
        </div>

        {loadState !== 'error' && allSaves.length > 0 && (
          <LibraryToolbar
            searchQuery={searchQuery}
            onSearch={actions.setSearchQuery}
            platformsInLibrary={platformsInLibrary}
            platformFilter={platformFilter}
            onPlatformFilter={actions.setPlatformFilter}
            statusFilter={statusFilter}
            onStatusFilter={actions.setStatusFilter}
            onClearFilters={() => {
              actions.setPlatformFilter([]);
              actions.setStatusFilter([]);
            }}
            sort={sort}
            onSort={(next) => void handleSort(next)}
            isSorting={isSorting}
            viewMode={viewMode}
            onViewMode={actions.setViewMode}
          />
        )}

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
                  Add a link here, or share one from the Oshi phone app. Oshi&apos;s AI sorts each one into a
                  Category and writes a summary.
                </p>
                <button type="button" className={styles.primaryButton} onClick={() => setIsAddOpen(true)}>
                  Add links
                </button>
              </>
            ) : isSearching ? (
              <>
                <p className={styles.emptyTitle}>No results for “{deferredQuery.trim()}”</p>
                <p className={styles.emptyText}>
                  Try different words or check the spelling. Search looks through titles, summaries, notes, tags
                  and creators in every Category{isFiltering ? ', within the filters you chose' : ''}.
                </p>
                <button type="button" className={styles.primaryButton} onClick={actions.clearFilters}>
                  {isFiltering ? 'Clear search and filters' : 'Clear search'}
                </button>
              </>
            ) : isFiltering ? (
              <>
                <p className={styles.emptyTitle}>No saves match these filters</p>
                <p className={styles.emptyText}>
                  {activeCategory
                    ? `Nothing in ${activeCategory.name} has the status and platform you chose.`
                    : 'Nothing in your Library has the status and platform you chose.'}
                </p>
                <button type="button" className={styles.primaryButton} onClick={actions.clearFilters}>
                  Clear filters
                </button>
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
          <ul className={styles.grid} data-view={viewMode} data-save-list="" aria-label="Saves">
            {visibleSaves.map((save) => (
              <li key={save.id}>
                <SaveCard
                  save={save}
                  isSelected={save.id === selectedSaveId}
                  onOpen={selectSave}
                  isChecked={checkedSet.has(save.id)}
                  isSelecting={isSelecting}
                  onToggleCheck={handleToggleCheck}
                  searchQuery={deferredQuery}
                  variant={viewMode}
                />
              </li>
            ))}
          </ul>
        )}
      </main>

      {isAddOpen && (
        <AddLinksDialog
          isOnline={isOnline}
          freeSavesLeft={freeSavesLeft}
          savedUrls={savedUrls}
          addSave={actions.addSave}
          onClose={() => setIsAddOpen(false)}
          onAdded={handleAdded}
          onBatchFinished={handleBatchFinished}
          onOpenSave={openExistingSave}
        />
      )}

      {categoryDialog?.kind === 'new' && (
        <CategoryFormDialog
          category={null}
          categories={categories}
          categoriesLeft={categoriesLeftOnPlan}
          isOnline={isOnline}
          onSubmit={actions.createCategory}
          onDone={(created) => {
            setCategoryDialog(null);
            actions.showInfo(`“${created.name}” is ready. Oshi's AI will sort matching links into it.`);
          }}
          onClose={() => setCategoryDialog(null)}
        />
      )}

      {categoryDialog?.kind === 'edit' && dialogCategory && (
        <CategoryFormDialog
          category={dialogCategory}
          categories={categories}
          categoriesLeft={null}
          isOnline={isOnline}
          onSubmit={(name, emoji) =>
            actions.editCategory(dialogCategory.id, {
              // Only what changed: "Other" never sends a name.
              ...(name !== dialogCategory.name ? { name } : {}),
              ...(emoji !== (dialogCategory.emoji || DEFAULT_CATEGORY_EMOJI) ? { emoji } : {}),
            })
          }
          onDone={() => setCategoryDialog(null)}
          onClose={() => setCategoryDialog(null)}
        />
      )}

      {categoryDialog?.kind === 'delete' && dialogCategory && (
        <DeleteCategoryDialog
          category={dialogCategory}
          onClose={() => setCategoryDialog(null)}
          onConfirm={() => {
            setCategoryDialog(null);
            const moved = dialogCategory.total_count;
            actions.showInfo(
              `Deleted “${dialogCategory.name}”.${moved > 0 ? ` ${moved === 1 ? '1 Save' : `${moved} Saves`} moved to Other.` : ''}`,
            );
            void actions.deleteCategory(dialogCategory.id);
          }}
        />
      )}

      {isShortcutsOpen && <ShortcutsDialog onClose={() => setIsShortcutsOpen(false)} />}

      {activeMilestone !== null && (
        <MilestoneCelebration key={activeMilestone} days={activeMilestone} onClose={actions.clearMilestone} />
      )}

      {profile?.account_deleted_at && (
        <AccountRestorePrompt
          purgeAfter={profile.purge_after}
          onRestore={async () => {
            const outcome = await actions.restoreAccount();
            if (outcome.kind === 'failed') return outcome.message;
            actions.showInfo('Welcome back. Your account is restored.');
            return null;
          }}
          onKeepDeleted={() => handleSignOut('deleted')}
        />
      )}

      {selectedSave && (
        <SavePanel
          save={selectedSave}
          categories={categories}
          showTags={hasProFeatures(profile)}
          isOnline={isOnline}
          onClose={closePanel}
          onSetStatus={(id, status) => void actions.setStatus(id, status)}
          onMove={(id, categoryId) => void actions.moveToCategory(id, categoryId)}
          onSaveNote={actions.saveNote}
          onDelete={(id) => void actions.deleteSave(id)}
          onRetry={(id) => void actions.retrySave(id)}
        />
      )}
    </div>
  );
}

/** Put ?save=<id> in the address, or take it out, without a navigation. */
function writeSaveParam(id: string | null): void {
  const url = new URL(window.location.href);
  if ((url.searchParams.get(SAVE_PARAM) ?? null) === id) return;
  if (id) url.searchParams.set(SAVE_PARAM, id);
  else url.searchParams.delete(SAVE_PARAM);
  window.history.replaceState(window.history.state, '', url);
}

function KeyboardIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1" y="3.5" width="14" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M4 6.5h.01M6.67 6.5h.01M9.33 6.5h.01M12 6.5h.01M5 9.5h6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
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
