/**
 * savesStore — Zustand store for the Library screen.
 *
 * Simple client-side filtering approach:
 *   - On load/refresh, fetch ALL saves (no category filter) and store in allSaves.
 *   - Category tabs and search filter the in-memory allSaves array client-side.
 *   - No TTL, no per-category caching, no cache invalidation complexity.
 *   - GET /saves is called only: on app load, pull-to-refresh, header refresh, new save added.
 *
 * PRD §3.3 — Home Screen (Library)
 * API Contract §3 — Saves Endpoints
 * API Contract §4 — Categories Endpoints
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import { apiClient } from '../services/apiClient';
import analytics from '../services/analytics';
import type { SaveData } from '../components/OshiCard';
import { deleteCachedThumbnail } from '../utils/thumbnailCache';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type SortOption = 'ai_recommended' | 'recent' | 'oldest' | 'shortest' | 'manual';

export interface CategoryData {
  id: string;
  name: string;
  slug: string;
  emoji: string | null;
  sort_order: number;
  unread_count: number;
  total_count: number;
  /** true for the 11 seeded defaults; only custom categories count toward the free limit */
  is_system_default?: boolean;
  /** Pro per-category reminder time, UTC "HH:MM:SS+00"; absent when unset */
  reminder_override_time?: string;
}

export interface UndoEntry {
  id: string;
  action: 'done' | 'skipped' | 'deleted';
  label: string;
  save: SaveData;
  previousStatus: SaveData['status'];
  timestamp: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const SORT_STORAGE_KEY = 'oshi_sort_global';
/** When the free-plan upsell banner was last dismissed (ms epoch); it returns after UPSELL_SNOOZE_MS */
const UPSELL_DISMISSED_KEY = 'oshi_upsell_dismissed_at';
const UPSELL_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Filter allSaves by category, search, platform, and status.
 * A non-empty search ignores the category tab (PRD §3.3.8).
 * Platform and status are independent: only apply when their array is non-empty.
 * - Only platform chips selected → show saves matching that platform (any status).
 * - Only status chips selected → show saves matching that status (any platform).
 * - Both selected → show saves matching both.
 */
function applyFilter(
  allSaves: SaveData[],
  activeCategoryId: string | null,
  searchQuery: string,
  platformFilter: string[],
  statusFilter: string[],
): SaveData[] {
  let result = allSaves;
  const q = searchQuery.trim().toLowerCase();

  // PRD §3.3.8: a search covers every category, whichever tab is open
  if (activeCategoryId && !q) {
    result = result.filter((sv) => sv.category?.id === activeCategoryId);
  }

  if (q) {
    // Scope per PRD §3.3.8: title, summary, personal note, tags, creator (+ the link)
    result = result.filter((sv) => {
      const title = sv.title?.toLowerCase() ?? '';
      const creator = sv.creator_name?.toLowerCase() ?? '';
      const summary = sv.summary?.toLowerCase() ?? '';
      const note = sv.user_note?.toLowerCase() ?? '';
      const tags = Array.isArray(sv.tags) ? sv.tags : [];
      const tagMatch = tags.some((t) => typeof t === 'string' && t.toLowerCase().includes(q));
      return (
        title.includes(q) ||
        creator.includes(q) ||
        summary.includes(q) ||
        note.includes(q) ||
        tagMatch ||
        sv.url?.toLowerCase().includes(q)
      );
    });
  }

  // Apply platform filter only when at least one platform chip is selected (independent of status)
  if (platformFilter.length > 0) {
    const platformSet = new Set(platformFilter.map((p) => p.toLowerCase()));
    result = result.filter((sv) => sv.platform != null && platformSet.has(String(sv.platform).toLowerCase()));
  }

  // Apply status filter only when at least one status chip is selected (independent of platform)
  if (statusFilter.length > 0) {
    const statusSet = new Set(statusFilter.map((s) => s.toLowerCase()));
    result = result.filter((sv) => sv.status != null && statusSet.has(String(sv.status).toLowerCase()));
  }

  return result;
}

/** The filter inputs that applyFilter derives the visible list from. */
interface FilterState {
  activeCategoryId: string | null;
  searchQuery: string;
  platformFilter: string[];
  statusFilter: string[];
}

/**
 * Derive the { allSaves, saves } slice from a new master list, using the
 * store's current filters unless explicitly overridden.
 *
 * Every mutation that touches allSaves goes through this helper so the
 * visible `saves` list can never drift out of sync with the master list —
 * previously each of ~20 call sites repeated the applyFilter(...) spread
 * by hand.
 */
function withDerivedSaves(
  current: FilterState,
  allSaves: SaveData[],
  overrides: Partial<FilterState> = {},
): { allSaves: SaveData[]; saves: SaveData[] } {
  const f = { ...current, ...overrides };
  return {
    allSaves,
    saves: applyFilter(allSaves, f.activeCategoryId, f.searchQuery, f.platformFilter, f.statusFilter),
  };
}

/** The slices the Category helpers below read. */
type CategorySlices = FilterState & { categories: CategoryData[]; allSaves: SaveData[] };

/** Rename a Category in its tab and on every card that shows it. */
function withCategoryRenamed(
  s: CategorySlices,
  change: Pick<CategoryData, 'id' | 'name' | 'emoji'>,
): { categories: CategoryData[]; allSaves: SaveData[]; saves: SaveData[] } {
  const { id, name, emoji } = change;
  return {
    categories: s.categories.map((c) => (c.id === id ? { ...c, name, emoji } : c)),
    ...withDerivedSaves(
      s,
      s.allSaves.map((sv) => (sv.category?.id === id ? { ...sv, category: { id, name } } : sv)),
    ),
  };
}

/** Drop a Category's tab, and go back to "All" if it was the open one. */
function withCategoryRemoved(
  s: CategorySlices,
  id: string,
): { categories: CategoryData[] } & Partial<FilterState & { allSaves: SaveData[]; saves: SaveData[] }> {
  const categories = s.categories.filter((c) => c.id !== id);
  if (s.activeCategoryId !== id) return { categories };
  return {
    categories,
    activeCategoryId: null,
    ...withDerivedSaves(s, s.allSaves, { activeCategoryId: null }),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// State & actions
// ─────────────────────────────────────────────────────────────────────────────

interface SavesState {
  // Master list — all saves for the user, unfiltered by category
  allSaves: SaveData[];
  // Visible saves — allSaves filtered by activeCategoryId + searchQuery
  saves: SaveData[];
  categories: CategoryData[];

  // UI
  isLoading: boolean;
  isRefreshing: boolean;
  activeCategoryId: string | null; // null = "All"
  searchQuery: string;
  sortOption: SortOption;
  viewMode: 'grid' | 'list';
  platformFilter: string[];
  statusFilter: string[];

  // Multi-select
  isMultiSelectActive: boolean;
  selectedIds: Set<string>;

  // Undo
  undoEntry: UndoEntry | null;

  // Notification / trial banners
  notificationReaskDue: boolean;
  trialExpiryBannerDue: boolean;
  trialBannerDismissed: boolean;
  /** PRD §8.3 day-5 soft upsell for trial users (server flag, minus a 7-day snooze) */
  upsellBannerDue: boolean;
  /** PRD §3.7.4 free-plan banner (server flag) */
  downgradeBannerDue: boolean;
  /** "Dismissible once per session" — in memory only, so it returns next launch */
  downgradeBannerDismissed: boolean;
}

interface SavesActions {
  fetchCategories: () => Promise<void>;
  /**
   * Category management (Settings). Each throws on API failure so the caller
   * can show its own message (and detect the free-tier limit on create).
   */
  createCategory: (name: string, emoji: string) => Promise<CategoryData>;
  /** `name` left out keeps the current one ("Other" never sends a name). */
  updateCategory: (
    id: string,
    changes: { name?: string; emoji: string; reminderOverrideTime?: string | null },
  ) => Promise<void>;
  deleteCategory: (id: string) => Promise<void>;
  /** Swap a category with its neighbour; optimistic, rolled back on failure. */
  moveCategory: (index: number, direction: 'up' | 'down') => Promise<void>;
  /** Fetch ALL saves (no category filter). Only call on load, refresh, or after adding a save. */
  fetchSaves: (opts?: { refresh?: boolean }) => Promise<void>;
  /** Updates activeCategoryId and immediately re-derives the visible saves client-side — no API call. */
  setActiveCategory: (categoryId: string | null) => void;
  setSearchQuery: (query: string) => void;
  setPlatformFilter: (platforms: string[]) => void;
  setStatusFilter: (statuses: string[]) => void;
  clearAllFilters: () => void;
  setSortOption: (option: SortOption) => Promise<void>;
  toggleViewMode: () => void;

  // Single-item actions
  markDone: (save: SaveData) => Promise<void>;
  markSkipped: (save: SaveData) => Promise<void>;
  deleteSave: (save: SaveData) => Promise<void>;
  retrySave: (save: SaveData) => Promise<void>;
  undoAction: () => Promise<void>;
  clearUndo: () => void;

  // Multi-select
  activateMultiSelect: (initialSaveId: string) => void;
  deactivateMultiSelect: () => void;
  toggleSelect: (saveId: string) => void;
  selectAllInCategory: () => void;
  bulkMarkDone: () => Promise<void>;
  bulkSkip: () => Promise<void>;
  bulkDelete: () => Promise<void>;
  bulkMoveCategory: (categoryId: string) => Promise<void>;

  /** Merge a partial change into one Save already in allSaves (local edits) */
  updateSave: (updatedSave: Partial<SaveData> & { id: string }) => void;

  // Realtime (services/realtime.ts) — changes made on another device or by the server
  /** Merge a whole Save into allSaves (or add it on top when new) and re-derive */
  upsertSave: (save: SaveData) => void;
  /** Drop a Save that was deleted elsewhere */
  removeSave: (id: string) => void;
  /** A Category was renamed or re-emojied elsewhere: update the tab and the cards */
  applyCategoryChange: (change: Pick<CategoryData, 'id' | 'name' | 'emoji'>) => void;
  /** A Category was deleted elsewhere: drop its tab and leave it if it was open */
  removeCategory: (id: string) => void;

  // Local helpers
  addSaveToTop: (save: SaveData) => void;

  // Banners
  checkUserFlags: () => Promise<void>;
  dismissTrialBanner: () => void;
  dismissUpsellBanner: () => void;
  dismissDowngradeBanner: () => void;

  // Helpers
  loadSortPreference: () => Promise<void>;
}

type SavesStore = SavesState & SavesActions;

// ─────────────────────────────────────────────────────────────────────────────
// Store
// ─────────────────────────────────────────────────────────────────────────────

export const useSavesStore = create<SavesStore>((set, get) => {
  /**
   * Shared optimistic status mutation behind markDone/markSkipped:
   * set status locally + arm undo → PATCH + engagement signal → roll back
   * to the previous status if the API call fails.
   */
  async function mutateStatus(
    save: SaveData,
    status: 'done' | 'skipped',
    label: string,
  ): Promise<void> {
    const prev = save.status;
    set((s) => ({
      ...withDerivedSaves(
        s,
        s.allSaves.map((sv) => (sv.id === save.id ? { ...sv, status } : sv)),
      ),
      undoEntry: {
        id: save.id,
        action: status,
        label,
        save,
        previousStatus: prev,
        timestamp: Date.now(),
      },
    }));
    try {
      await apiClient.patch(`/saves/${save.id}`, { status });
      await apiClient.post('/engagement/signal', { save_id: save.id, action: status });
      if (status === 'done') void deleteCachedThumbnail(save.id);
      void get().fetchCategories();
    } catch {
      set((s) =>
        withDerivedSaves(
          s,
          s.allSaves.map((sv) => (sv.id === save.id ? { ...sv, status: prev } : sv)),
        ),
      );
    }
  }

  return {
  // ── Initial state ─────────────────────────────────────────────────────────
  allSaves: [],
  saves: [],
  categories: [],
  isLoading: false,
  isRefreshing: false,
  activeCategoryId: null,
  searchQuery: '',
  platformFilter: [],
  statusFilter: [],
  sortOption: 'ai_recommended',
  viewMode: 'grid',
  isMultiSelectActive: false,
  selectedIds: new Set<string>(),
  undoEntry: null,
  notificationReaskDue: false,
  trialExpiryBannerDue: false,
  trialBannerDismissed: false,
  upsellBannerDue: false,
  downgradeBannerDue: false,
  downgradeBannerDismissed: false,

  // ── Categories ────────────────────────────────────────────────────────────

  async fetchCategories(): Promise<void> {
    try {
      const res = await apiClient.get<{ categories: CategoryData[] }>('/categories');
      set({ categories: res.data.categories });
    } catch {
      // Silently fail — categories will remain as-is
    }
  },

  async createCategory(name, emoji): Promise<CategoryData> {
    const res = await apiClient.post<CategoryData>('/categories', { name, emoji });
    set((s) => ({ categories: [...s.categories, res.data] }));
    return res.data;
  },

  async updateCategory(id, { name, emoji, reminderOverrideTime }): Promise<void> {
    await apiClient.patch(`/categories/${id}`, {
      ...(name !== undefined ? { name } : {}),
      emoji,
      ...(reminderOverrideTime !== undefined ? { reminder_override_time: reminderOverrideTime } : {}),
    });
    set((s) => {
      const current = s.categories.find((c) => c.id === id);
      // Deleted elsewhere meanwhile: Realtime has already removed it.
      if (!current) return {};
      const renamed = withCategoryRenamed(s, { id, name: name ?? current.name, emoji });
      const categories = renamed.categories.map((c) => {
        if (c.id !== id || reminderOverrideTime === undefined) return c;
        const next: CategoryData = { ...c };
        if (reminderOverrideTime === null) delete next.reminder_override_time;
        else next.reminder_override_time = reminderOverrideTime;
        return next;
      });
      return { ...renamed, categories };
    });
  },

  async deleteCategory(id): Promise<void> {
    await apiClient.delete(`/categories/${id}`);
    set((s) => withCategoryRemoved(s, id));
    // The server moved this category's saves to "Other" — reload both lists
    // so cards and tab counts reflect the move.
    await Promise.all([get().fetchSaves({ refresh: true }), get().fetchCategories()]);
  },

  async moveCategory(index, direction): Promise<void> {
    const before = get().categories;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    const moved = before[index];
    const neighbour = before[targetIndex];
    if (!moved || !neighbour) return;

    // Swap the two rows' existing sort_order values (rather than writing list
    // indexes) so every other category keeps its stored position.
    const reordered = [...before];
    reordered[index] = { ...neighbour, sort_order: moved.sort_order };
    reordered[targetIndex] = { ...moved, sort_order: neighbour.sort_order };
    set({ categories: reordered });

    try {
      await Promise.all([
        apiClient.patch(`/categories/${moved.id}`, { sort_order: neighbour.sort_order }),
        apiClient.patch(`/categories/${neighbour.id}`, { sort_order: moved.sort_order }),
      ]);
    } catch {
      set({ categories: before });
      void get().fetchCategories();
    }
  },

  // ── Saves ─────────────────────────────────────────────────────────────────
  // Fetches ALL saves without a category filter. Category tabs filter client-side.

  async fetchSaves(opts): Promise<void> {
    const { sortOption } = get();
    const refresh = opts?.refresh ?? false;

    set({ isLoading: !refresh, isRefreshing: refresh });

    try {
      const res = await apiClient.get<{
        saves: SaveData[];
        next_cursor: string | null;
        total_count: number;
        has_more: boolean;
      }>('/saves', {
        params: { sort: sortOption, limit: '500' },
      });

      // Derive with the filters as they are NOW (post-await) — the user may
      // have switched category/search while the request was in flight.
      set(withDerivedSaves(get(), res.data.saves));
    } catch {
      // Network error — keep existing data
    } finally {
      set({ isLoading: false, isRefreshing: false });
    }
  },

  // ── Category switching ────────────────────────────────────────────────────
  // Only updates activeCategoryId — no API call. Visible saves re-derived immediately.

  setActiveCategory(categoryId): void {
    const s = get();
    set({
      activeCategoryId: categoryId,
      ...withDerivedSaves(s, s.allSaves, { activeCategoryId: categoryId }),
    });
    if (categoryId !== s.activeCategoryId) {
      analytics.libraryCategoryTabChanged(
        s.categories.find((c) => c.id === categoryId)?.name ?? 'All',
      );
    }
  },

  // ── Search ────────────────────────────────────────────────────────────────
  // Client-side filter — no API call.

  setSearchQuery(query): void {
    const s = get();
    const derived = withDerivedSaves(s, s.allSaves, { searchQuery: query });
    set({ searchQuery: query, ...derived });
    // HomeScreen debounces input, so this fires once per settled query
    const trimmed = query.trim();
    if (trimmed.length > 0) {
      analytics.librarySearchPerformed({ query_length: trimmed.length, result_count: derived.saves.length });
    }
  },

  setPlatformFilter(platforms): void {
    const s = get();
    set({
      platformFilter: platforms,
      ...withDerivedSaves(s, s.allSaves, { platformFilter: platforms }),
    });
  },

  setStatusFilter(statuses): void {
    const s = get();
    set({
      statusFilter: statuses,
      ...withDerivedSaves(s, s.allSaves, { statusFilter: statuses }),
    });
  },

  clearAllFilters(): void {
    const s = get();
    const cleared = { searchQuery: '', platformFilter: [], statusFilter: [] };
    set({
      ...cleared,
      ...withDerivedSaves(s, s.allSaves, cleared),
    });
  },

  // ── Sort ──────────────────────────────────────────────────────────────────

  async setSortOption(option): Promise<void> {
    set({ sortOption: option });
    analytics.librarySortChanged({ sort: option });
    try {
      await AsyncStorage.setItem(SORT_STORAGE_KEY, option);
    } catch {
      // Ignore storage failures
    }
    await get().fetchSaves();
  },

  async loadSortPreference(): Promise<void> {
    try {
      const saved = await AsyncStorage.getItem(SORT_STORAGE_KEY);
      if (saved && ['ai_recommended', 'recent', 'oldest', 'shortest', 'manual'].includes(saved)) {
        set({ sortOption: saved as SortOption });
      } else {
        set({ sortOption: 'ai_recommended' });
      }
    } catch {
      set({ sortOption: 'ai_recommended' });
    }
  },

  // ── View mode ─────────────────────────────────────────────────────────────

  toggleViewMode(): void {
    const next = get().viewMode === 'grid' ? 'list' : 'grid';
    set({ viewMode: next });
    analytics.libraryViewModeToggled(next);
  },

  // ── Single-item actions ───────────────────────────────────────────────────

  async markDone(save): Promise<void> {
    await mutateStatus(save, 'done', 'Marked as Done');
  },

  async markSkipped(save): Promise<void> {
    await mutateStatus(save, 'skipped', 'Skipped');
  },

  async deleteSave(save): Promise<void> {
    set((s) => ({
      ...withDerivedSaves(s, s.allSaves.filter((sv) => sv.id !== save.id)),
      undoEntry: {
        id: save.id,
        action: 'deleted',
        label: 'Deleted',
        save,
        previousStatus: save.status,
        timestamp: Date.now(),
      },
    }));
    try {
      await apiClient.delete(`/saves/${save.id}`);
      void deleteCachedThumbnail(save.id);
      void get().fetchCategories();
    } catch {
      set((s) => withDerivedSaves(s, [...s.allSaves, save]));
    }
  },

  async retrySave(save): Promise<void> {
    analytics.saveRetried(save.id);
    set((s) =>
      withDerivedSaves(
        s,
        s.allSaves.map((sv) =>
          sv.id === save.id ? { ...sv, processing_status: 'processing' as const } : sv,
        ),
      ),
    );
    try {
      await apiClient.post(`/saves/${save.id}/retry`);
    } catch {
      set((s) =>
        withDerivedSaves(
          s,
          s.allSaves.map((sv) =>
            sv.id === save.id ? { ...sv, processing_status: 'failed' as const } : sv,
          ),
        ),
      );
    }
  },

  async undoAction(): Promise<void> {
    const { undoEntry } = get();
    if (!undoEntry) return;
    analytics.undoActionUsed(undoEntry.action);

    if (undoEntry.action === 'deleted') {
      set((s) => ({
        ...withDerivedSaves(s, [undoEntry.save, ...s.allSaves]),
        undoEntry: null,
      }));
      try {
        // PATCH can't touch soft-deleted rows (routes filter deletedAt: null) —
        // the dedicated restore endpoint clears the delete flag instead.
        await apiClient.post(`/saves/${undoEntry.id}/restore`);
      } catch {
        set((s) => withDerivedSaves(s, s.allSaves.filter((sv) => sv.id !== undoEntry.id)));
      }
    } else {
      set((s) => ({
        ...withDerivedSaves(
          s,
          s.allSaves.map((sv) =>
            sv.id === undoEntry.id ? { ...sv, status: undoEntry.previousStatus } : sv,
          ),
        ),
        undoEntry: null,
      }));
      try {
        await apiClient.patch(`/saves/${undoEntry.id}`, { status: undoEntry.previousStatus });
      } catch {
        // Revert failed — leave as-is
      }
    }
  },

  clearUndo(): void {
    set({ undoEntry: null });
  },

  // ── Multi-select ──────────────────────────────────────────────────────────

  activateMultiSelect(initialSaveId): void {
    set({ isMultiSelectActive: true, selectedIds: new Set([initialSaveId]) });
    analytics.libraryMultiSelectActivated();
  },

  deactivateMultiSelect(): void {
    set({ isMultiSelectActive: false, selectedIds: new Set() });
  },

  toggleSelect(saveId): void {
    set((s) => {
      const next = new Set(s.selectedIds);
      if (next.has(saveId)) next.delete(saveId);
      else next.add(saveId);
      return { selectedIds: next };
    });
  },

  selectAllInCategory(): void {
    set((s) => ({ selectedIds: new Set(s.saves.map((sv) => sv.id)) }));
  },

  async bulkMarkDone(): Promise<void> {
    const { selectedIds } = get();
    const ids = [...selectedIds];
    analytics.libraryBulkActionPerformed({ action: 'done', count: ids.length });
    set((s) => ({
      ...withDerivedSaves(
        s,
        s.allSaves.map((sv) => (selectedIds.has(sv.id) ? { ...sv, status: 'done' as const } : sv)),
      ),
      isMultiSelectActive: false,
      selectedIds: new Set<string>(),
    }));
    await Promise.allSettled(ids.map((id) => apiClient.patch(`/saves/${id}`, { status: 'done' })));
    ids.forEach((id) => void deleteCachedThumbnail(id));
    void get().fetchCategories();
  },

  async bulkSkip(): Promise<void> {
    const { selectedIds } = get();
    const ids = [...selectedIds];
    analytics.libraryBulkActionPerformed({ action: 'skip', count: ids.length });
    set((s) => ({
      ...withDerivedSaves(
        s,
        s.allSaves.map((sv) =>
          selectedIds.has(sv.id) ? { ...sv, status: 'skipped' as const } : sv,
        ),
      ),
      isMultiSelectActive: false,
      selectedIds: new Set<string>(),
    }));
    await Promise.allSettled(
      ids.map((id) => apiClient.patch(`/saves/${id}`, { status: 'skipped' })),
    );
    void get().fetchCategories();
  },

  async bulkDelete(): Promise<void> {
    const { selectedIds } = get();
    const ids = [...selectedIds];
    analytics.libraryBulkActionPerformed({ action: 'delete', count: ids.length });
    set((s) => ({
      ...withDerivedSaves(s, s.allSaves.filter((sv) => !selectedIds.has(sv.id))),
      isMultiSelectActive: false,
      selectedIds: new Set<string>(),
    }));
    await Promise.allSettled(ids.map((id) => apiClient.delete(`/saves/${id}`)));
    ids.forEach((id) => void deleteCachedThumbnail(id));
    void get().fetchCategories();
  },

  async bulkMoveCategory(categoryId): Promise<void> {
    const { selectedIds } = get();
    const ids = [...selectedIds];
    analytics.libraryBulkActionPerformed({ action: 'move', count: ids.length });
    const targetCat = get().categories.find((c) => c.id === categoryId);
    if (!targetCat) return;
    set((s) => ({
      ...withDerivedSaves(
        s,
        s.allSaves.map((sv) =>
          selectedIds.has(sv.id)
            ? { ...sv, category: { id: targetCat.id, name: targetCat.name } }
            : sv,
        ),
      ),
      isMultiSelectActive: false,
      selectedIds: new Set<string>(),
    }));
    await Promise.allSettled(
      ids.map((id) => apiClient.patch(`/saves/${id}`, { category_id: categoryId })),
    );
    void get().fetchCategories();
  },

  // Merges a local edit (detail screen, Category picker) into one Save.
  updateSave(updatedSave): void {
    set((s) =>
      withDerivedSaves(
        s,
        s.allSaves.map((sv) => (sv.id === updatedSave.id ? { ...sv, ...updatedSave } : sv)),
      ),
    );
  },

  // ── Realtime (Supabase) ───────────────────────────────────────────────────
  // services/realtime.ts turns each change event into one of these calls
  // (ADR-0013); each re-derives the visible list once (ADR-0012).

  upsertSave(save): void {
    set((s) => {
      const exists = s.allSaves.some((sv) => sv.id === save.id);
      // A Save new to this device (added or restored elsewhere) goes on top,
      // as a Save added on this device does (addSaveToTop).
      const allSaves = exists
        ? s.allSaves.map((sv) => (sv.id === save.id ? { ...sv, ...save } : sv))
        : [save, ...s.allSaves];
      return withDerivedSaves(s, allSaves);
    });
  },

  removeSave(id): void {
    const s = get();
    if (!s.allSaves.some((sv) => sv.id === id)) return;
    const selectedIds = new Set(s.selectedIds);
    selectedIds.delete(id);
    set({ ...withDerivedSaves(s, s.allSaves.filter((sv) => sv.id !== id)), selectedIds });
    void deleteCachedThumbnail(id);
  },

  applyCategoryChange(change): void {
    set((s) => withCategoryRenamed(s, change));
  },

  removeCategory(id): void {
    set((s) => withCategoryRemoved(s, id));
  },

  // Adds a newly created save to the top of allSaves and re-derives visible list.
  addSaveToTop(save): void {
    set((s) => {
      const existing = s.allSaves.find((sv) => sv.id === save.id);
      const allSaves = existing
        ? s.allSaves.map((sv) => (sv.id === save.id ? save : sv))
        : [save, ...s.allSaves];

      // Optimistically bump category counts so the tab badge updates immediately
      const categories = s.categories.map((cat) =>
        cat.id === save.category?.id
          ? { ...cat, unread_count: cat.unread_count + 1, total_count: cat.total_count + 1 }
          : cat,
      );

      return { ...withDerivedSaves(s, allSaves), categories };
    });
  },

  // ── User flags (notification re-ask, trial banner) ────────────────────────

  async checkUserFlags(): Promise<void> {
    try {
      const res = await apiClient.get<{
        notification_reask_due?: boolean;
        trial_expiry_banner_due?: boolean;
        upsell_banner_due?: boolean;
        downgrade_banner_due?: boolean;
      }>('/users/me');

      let isUpsellSnoozed = false;
      try {
        const dismissedAt = Number(await AsyncStorage.getItem(UPSELL_DISMISSED_KEY));
        isUpsellSnoozed = dismissedAt > 0 && Date.now() - dismissedAt < UPSELL_SNOOZE_MS;
      } catch {
        // Storage unavailable — show the banner
      }

      set({
        notificationReaskDue: res.data.notification_reask_due ?? false,
        trialExpiryBannerDue: res.data.trial_expiry_banner_due ?? false,
        upsellBannerDue: (res.data.upsell_banner_due ?? false) && !isUpsellSnoozed,
        downgradeBannerDue: res.data.downgrade_banner_due ?? false,
      });
    } catch {
      // Ignore
    }
  },

  dismissTrialBanner(): void {
    set({ trialBannerDismissed: true });
  },

  dismissDowngradeBanner(): void {
    set({ downgradeBannerDismissed: true });
    analytics.downgradeBannerDismissed();
  },

  dismissUpsellBanner(): void {
    set({ upsellBannerDue: false });
    void AsyncStorage.setItem(UPSELL_DISMISSED_KEY, String(Date.now())).catch(() => {
      // Not persisted — the banner returns on the next flag check
    });
  },
  };
});

// ─────────────────────────────────────────────────────────────────────────────
// Typed selector hooks
// ─────────────────────────────────────────────────────────────────────────────

export function useSaves(): SaveData[] {
  return useSavesStore((s) => s.saves);
}

export function useCategories(): CategoryData[] {
  return useSavesStore((s) => s.categories);
}

export function useSavesLoading(): { isLoading: boolean; isRefreshing: boolean } {
  return useSavesStore(
    useShallow((s) => ({
      isLoading: s.isLoading,
      isRefreshing: s.isRefreshing,
    })),
  );
}

export function useSavesUI() {
  return useSavesStore(
    useShallow((s) => ({
      activeCategoryId: s.activeCategoryId,
      searchQuery: s.searchQuery,
      sortOption: s.sortOption,
      viewMode: s.viewMode,
      platformFilter: s.platformFilter,
      statusFilter: s.statusFilter,
    })),
  );
}

export function useMultiSelect() {
  return useSavesStore(
    useShallow((s) => ({
      isMultiSelectActive: s.isMultiSelectActive,
      selectedIds: s.selectedIds,
      selectedCount: s.selectedIds.size,
    })),
  );
}

export function useSavesActions() {
  return useSavesStore(
    useShallow((s) => ({
      fetchCategories: s.fetchCategories,
      createCategory: s.createCategory,
      updateCategory: s.updateCategory,
      deleteCategory: s.deleteCategory,
      moveCategory: s.moveCategory,
      fetchSaves: s.fetchSaves,
      setActiveCategory: s.setActiveCategory,
      setSearchQuery: s.setSearchQuery,
      setPlatformFilter: s.setPlatformFilter,
      setStatusFilter: s.setStatusFilter,
      clearAllFilters: s.clearAllFilters,
      setSortOption: s.setSortOption,
      toggleViewMode: s.toggleViewMode,
      markDone: s.markDone,
      markSkipped: s.markSkipped,
      deleteSave: s.deleteSave,
      retrySave: s.retrySave,
      undoAction: s.undoAction,
      clearUndo: s.clearUndo,
      activateMultiSelect: s.activateMultiSelect,
      deactivateMultiSelect: s.deactivateMultiSelect,
      toggleSelect: s.toggleSelect,
      selectAllInCategory: s.selectAllInCategory,
      bulkMarkDone: s.bulkMarkDone,
      bulkSkip: s.bulkSkip,
      bulkDelete: s.bulkDelete,
      bulkMoveCategory: s.bulkMoveCategory,
      updateSave: s.updateSave,
      upsertSave: s.upsertSave,
      removeSave: s.removeSave,
      applyCategoryChange: s.applyCategoryChange,
      removeCategory: s.removeCategory,
      addSaveToTop: s.addSaveToTop,
      checkUserFlags: s.checkUserFlags,
      dismissTrialBanner: s.dismissTrialBanner,
      dismissUpsellBanner: s.dismissUpsellBanner,
      dismissDowngradeBanner: s.dismissDowngradeBanner,
      loadSortPreference: s.loadSortPreference,
    })),
  );
}
