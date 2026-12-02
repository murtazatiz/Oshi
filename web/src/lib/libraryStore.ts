'use client';

/**
 * The web Library's state: every Save and Category, the open Category, the
 * Save open in the reading panel, the person's profile, and whether the
 * browser is online. The same model as the phone's savesStore (ADR-0001):
 * fetch everything once, filter in memory, and never clear the list before a
 * fetch has succeeded (ADR-0002).
 *
 * Live changes from Realtime (lib/realtime.ts) arrive as upsertSave /
 * removeSave / applyCategoryChange / removeCategory. A change that lands while
 * a full load is in flight is replayed on top of that load's result, so a
 * slower, older response can't wipe out a newer live change.
 *
 * The person's own actions (setStatus, moveToCategory, saveNote, deleteSave,
 * retrySave, deleteCategory, moveCategory) are optimistic: the screen changes
 * at once, the request follows, and a failure puts back exactly what it
 * changed and shows a friendly message (ADR-0002's spirit: never lose what's
 * on screen). Making or renaming a Category waits for the server instead, so
 * its dialog can keep what was typed if it fails.
 *
 * Settings (#18) change the same profile and Categories, so they live here too:
 * the Library and Settings always agree, and moving between them costs nothing.
 */
import { create } from 'zustand';
import type { AddOutcome } from './addLinks';
import analytics from './analytics';
import { api, ApiError } from './api';
import { isOtherCategory } from './categoryRules';
import {
  DEFAULT_PREFERENCES,
  filterSaves,
  readPreferences,
  type SortOption,
  type ViewMode,
  writeSortPreference,
  writeViewPreference,
} from './libraryFilter';
import { FREE_MONTHLY_SAVE_LIMIT } from './limits';
import { parseLocalTime, utcTimetzToLocal } from './reminderTime';
import type {
  Category,
  ListCategoriesResponse,
  ListSavesResponse,
  Profile,
  ReminderDay,
  ReminderSettingsResponse,
  Save,
  SaveStatus,
  SignalResponse,
} from './types';

export type LoadState = 'loading' | 'ready' | 'error';

/** How creating or editing a Category went (#17). */
export type CategoryOutcome =
  | { kind: 'done'; category: Category }
  | { kind: 'limit'; message: string }
  | { kind: 'failed'; message: string };

/** How a Settings change went (#18). */
export type SettingsOutcome = { kind: 'done' } | { kind: 'failed'; message: string };

/** The message at the bottom of the screen: an undo offer, news, or an error. */
export type Toast =
  | { kind: 'undo'; id: number; message: string; saveId: string }
  | { kind: 'info'; id: number; message: string }
  | { kind: 'error'; id: number; message: string };

export interface LibraryState {
  allSaves: Save[];
  categories: Category[];
  loadState: LoadState;
  /** The last load's error, kept while older data is still on screen */
  errorMessage: string | null;
  /** null = All saves */
  activeCategoryId: string | null;
  /** Search text (#16): while set, every Category is searched */
  searchQuery: string;
  /** Empty: every platform */
  platformFilter: string[];
  /** Empty: every status */
  statusFilter: SaveStatus[];
  /** Device preference: the server's order for GET /saves */
  sort: SortOption;
  /** Device preference */
  viewMode: ViewMode;
  /** The Save open in the reading panel */
  selectedSaveId: string | null;
  /** GET /users/me; null until loaded */
  profile: Profile | null;
  toast: Toast | null;
  /** navigator.onLine, kept current by lib/realtime.ts; actions are disabled while false */
  isOnline: boolean;
  /** When the last full load succeeded (ms since epoch), 0 before the first */
  loadedAt: number;
}

interface LibraryActions {
  /** Fetch every Save and Category. Keeps what's on screen if it fails. */
  load: (opts?: { signal?: AbortSignal }) => Promise<void>;
  /** Re-read Categories only: counts, order, and ones made elsewhere. */
  refreshCategories: () => Promise<void>;
  /** GET /users/me. Resolves false if it failed (what's on screen stays). */
  loadProfile: () => Promise<boolean>;
  /** Open a Category (null: All saves). Clears the search, which would hide it. */
  setActiveCategory: (id: string | null) => void;
  setSearchQuery: (query: string) => void;
  setPlatformFilter: (platforms: string[]) => void;
  setStatusFilter: (statuses: SaveStatus[]) => void;
  clearFilters: () => void;
  /** Re-sorts by reloading the Library in the new order (the server sorts, as for the phone). */
  setSort: (sort: SortOption) => Promise<void>;
  setViewMode: (viewMode: ViewMode) => void;
  /** Read this browser's sort and view; call once on mount, before the first load. */
  restorePreferences: () => void;
  /** Open a Save in the reading panel (null closes it). */
  selectSave: (id: string | null) => void;
  setOnline: (isOnline: boolean) => void;

  // The person's own actions (optimistic, rolled back on failure)
  /** POST /saves (#15). The new Save goes on top; the AI fills it in live. */
  addSave: (url: string) => Promise<AddOutcome>;
  showInfo: (message: string) => void;
  setStatus: (id: string, status: SaveStatus) => Promise<void>;
  moveToCategory: (id: string, categoryId: string) => Promise<void>;
  /** Resolves false when the note couldn't be saved (the panel keeps the text). */
  saveNote: (id: string, note: string) => Promise<boolean>;
  deleteSave: (id: string) => Promise<void>;
  undoDelete: () => Promise<void>;
  retrySave: (id: string) => Promise<void>;
  /** The 'opened' engagement signal: smart sort, and the Streak (ADR-0029). */
  markOpened: (id: string) => Promise<void>;
  dismissToast: () => void;

  // Categories (#17)
  /** POST /categories. The AI offers it for the next Saves (ADR-0003). */
  createCategory: (name: string, emoji: string) => Promise<CategoryOutcome>;
  /** PATCH /categories/:id with a new name and/or emoji. */
  editCategory: (id: string, changes: { name?: string; emoji?: string }) => Promise<CategoryOutcome>;
  /** DELETE /categories/:id. Its Saves move to Other at once, and come back if it fails. */
  deleteCategory: (id: string) => Promise<void>;
  /** Swap places with the Category above or below, as on the phone. */
  moveCategory: (id: string, direction: 'up' | 'down') => Promise<void>;

  // Settings (#18)
  /** PATCH /users/me: the display name. */
  saveDisplayName: (name: string) => Promise<SettingsOutcome>;
  /** PATCH /users/me: the analytics opt-out (ADR-0024). Optimistic, like a switch should be. */
  setAnalyticsOptOut: (isOptedOut: boolean) => Promise<SettingsOutcome>;
  /** POST /users/avatar with a JPEG from lib/avatar.ts. */
  uploadAvatar: (photo: Blob) => Promise<SettingsOutcome>;
  /** PATCH /notifications/settings: time (UTC), days, Morning Digest (Pro). */
  saveReminders: (changes: {
    reminder_time?: string;
    reminder_days?: ReminderDay[];
    morning_digest?: boolean;
  }) => Promise<SettingsOutcome>;
  /** PATCH /categories/:id: a Category's own reminder time (UTC, Pro), or null for none. */
  setCategoryReminder: (id: string, time: string | null) => Promise<SettingsOutcome>;

  // Account (#19)
  /** DELETE /users/me: deletion in 30 days. The caller signs out. */
  deleteAccount: () => Promise<SettingsOutcome>;
  /** POST /users/me/restore, then reload everything. */
  restoreAccount: () => Promise<SettingsOutcome>;

  // Live changes (lib/realtime.ts)
  /** Merge a whole Save, or add it on top when it's new here. */
  upsertSave: (save: Save) => void;
  removeSave: (id: string) => void;
  /** A Category was renamed or re-emojied: update the sidebar and the cards. */
  applyCategoryChange: (change: Pick<Category, 'id' | 'name' | 'emoji'>) => void;
  /** A Category was deleted: drop it, and go back to All if it was open. */
  removeCategory: (id: string) => void;
  /** Sign-out: forget everything. */
  reset: () => void;
}

type LibraryStore = LibraryState & LibraryActions;
type Change = (s: LibraryState) => Partial<LibraryState>;

const initialState: LibraryState = {
  allSaves: [],
  categories: [],
  loadState: 'loading',
  errorMessage: null,
  activeCategoryId: null,
  searchQuery: '',
  platformFilter: [],
  statusFilter: [],
  sort: DEFAULT_PREFERENCES.sort,
  viewMode: DEFAULT_PREFERENCES.viewMode,
  selectedSaveId: null,
  profile: null,
  toast: null,
  isOnline: true,
  loadedAt: 0,
};

/** Live changes received while a full load is in flight, replayed onto its result. */
let changesDuringLoad: Change[] = [];
let loadsInFlight = 0;
/** Only the newest load's result is used, so an older one (a previous sort) can't land last. */
let latestLoad = 0;
let toastCounter = 0;
/** library_search_performed waits for typing to settle (#21). */
let searchTimer: ReturnType<typeof setTimeout> | null = null;
const SEARCH_SETTLE_MS = 1200;

/** The last deleted Save, where it was, and its DELETE request (undo waits for it). */
let lastDeleted: { save: Save; index: number; request: Promise<boolean> } | null = null;
/**
 * Saves being put back by undo. Realtime may still deliver the delete's own
 * echo after undo was pressed; for these ids it's ignored, so the card
 * doesn't vanish and reappear.
 */
const undoingIds = new Set<string>();

function withoutMissingCategory(s: LibraryState, categories: Category[]): Partial<LibraryState> {
  return s.activeCategoryId && !categories.some((c) => c.id === s.activeCategoryId)
    ? { categories, activeCategoryId: null }
    : { categories };
}

/** The person-facing message for a failed action. */
function failure(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.code === 'NETWORK_ERROR') return `${fallback} Check your connection and try again.`;
  return `${fallback} Please try again.`;
}

/** How a failed Settings change reads; a Pro-only refusal says so. */
function settingsFailure(err: unknown, fallback: string, proMessage?: string): SettingsOutcome {
  if (proMessage && err instanceof ApiError && err.code === 'FORBIDDEN') return { kind: 'failed', message: proMessage };
  return { kind: 'failed', message: failure(err, fallback) };
}

/** How a failed create or edit of a Category reads in its dialog. */
function categoryFailure(err: unknown, fallback: string): CategoryOutcome {
  if (err instanceof ApiError && err.code === 'CATEGORY_LIMIT_REACHED') return { kind: 'limit', message: err.message };
  if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
    return { kind: 'failed', message: `${fallback} Try a shorter name or another emoji.` };
  }
  return { kind: 'failed', message: failure(err, fallback) };
}

/** Categories in the server's order: sort_order, ties kept as they are (created first). */
function inServerOrder(categories: Category[]): Category[] {
  return [...categories].sort((a, b) => a.sort_order - b.sort_order);
}

/** Give these Categories these sort_order values, then put the list in order. */
function withSortOrders(categories: Category[], orders: Map<string, number>): Category[] {
  return inServerOrder(
    categories.map((c) => {
      const order = orders.get(c.id);
      return order === undefined ? c : { ...c, sort_order: order };
    }),
  );
}

/** Add `delta` Saves (and unread ones) to one Category's counts. */
function withCounts(categories: Category[], id: string, total: number, unread: number): Category[] {
  return categories.map((c) =>
    c.id === id
      ? { ...c, total_count: Math.max(0, c.total_count + total), unread_count: Math.max(0, c.unread_count + unread) }
      : c,
  );
}

function errorToast(message: string): Toast {
  toastCounter += 1;
  return { kind: 'error', id: toastCounter, message };
}

/** The fields of `save` that `changes` touches, as they are now (for rollback). */
function snapshot(save: Save, changes: Partial<Save>): Partial<Save> {
  const before: Record<string, unknown> = {};
  for (const key of Object.keys(changes)) before[key] = save[key as keyof Save];
  return before as Partial<Save>;
}

function patchLocal(saves: Save[], id: string, changes: Partial<Save>): Save[] {
  return saves.map((sv) => (sv.id === id ? { ...sv, ...changes } : sv));
}

function insertAt(saves: Save[], save: Save, index: number): Save[] {
  if (saves.some((sv) => sv.id === save.id)) return saves;
  const next = [...saves];
  next.splice(Math.min(index, next.length), 0, save);
  return next;
}

export const useLibraryStore = create<LibraryStore>((set, get) => {
  /** Apply a live change now, and again after any in-flight load lands. */
  function applyLive(change: Change): void {
    set((s) => change(s));
    if (loadsInFlight > 0) changesDuringLoad.push(change);
  }

  /**
   * Change some fields of one Save at once, send the request, and on failure
   * put back exactly those fields and show `failMessage` (null: the caller
   * shows its own message).
   */
  async function optimistic(
    id: string,
    changes: Partial<Save>,
    request: () => Promise<unknown>,
    failMessage: string | null,
  ): Promise<boolean> {
    const current = get().allSaves.find((sv) => sv.id === id);
    if (!current) return false;
    const before = snapshot(current, changes);
    applyLive((s) => ({ allSaves: patchLocal(s.allSaves, id, changes) }));
    try {
      await request();
      return true;
    } catch (err) {
      applyLive((s) => ({ allSaves: patchLocal(s.allSaves, id, before) }));
      if (failMessage) set({ toast: errorToast(failure(err, failMessage)) });
      return false;
    }
  }

  return {
    ...initialState,

    async load(opts) {
      loadsInFlight += 1;
      if (loadsInFlight === 1) changesDuringLoad = [];
      const thisLoad = ++latestLoad;
      const signal = opts?.signal;
      try {
        const [savesRes, categoriesRes] = await Promise.all([
          api<ListSavesResponse>('/saves', {
            query: { sort: get().sort, limit: 500 },
            ...(signal ? { signal } : {}),
          }),
          api<ListCategoriesResponse>('/categories', signal ? { signal } : {}),
        ]);
        if (thisLoad !== latestLoad) return;
        set((s) => {
          let next: LibraryState = {
            ...s,
            allSaves: savesRes.saves,
            ...withoutMissingCategory(s, categoriesRes.categories),
            loadState: 'ready',
            errorMessage: null,
            loadedAt: Date.now(),
          };
          for (const change of changesDuringLoad) next = { ...next, ...change(next) };
          return next;
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (thisLoad !== latestLoad) return;
        set((s) => ({
          errorMessage: err instanceof ApiError ? err.message : 'Something went wrong loading your Library.',
          loadState: s.loadState === 'ready' ? 'ready' : 'error',
        }));
      } finally {
        loadsInFlight -= 1;
        if (loadsInFlight === 0) changesDuringLoad = [];
      }
    },

    async refreshCategories() {
      try {
        const res = await api<ListCategoriesResponse>('/categories');
        applyLive((s) => withoutMissingCategory(s, res.categories));
      } catch {
        // Keep the current counts; the next change or load refreshes them.
      }
    },

    async loadProfile() {
      try {
        set({ profile: await api<Profile>('/users/me') });
        return true;
      } catch {
        // Plan-dependent extras (tags) stay hidden until it loads.
        return false;
      }
    },

    setActiveCategory(id) {
      if (id !== get().activeCategoryId) {
        const name = id ? get().categories.find((c) => c.id === id)?.name : 'All saves';
        if (name) analytics.libraryCategoryTabChanged(name);
      }
      set({ activeCategoryId: id, searchQuery: '' });
    },

    setSearchQuery(searchQuery) {
      set({ searchQuery });
      // Once per settled search, not per key (TC-ANL-01).
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = null;
      if (searchQuery.trim() === '') return;
      searchTimer = setTimeout(() => {
        searchTimer = null;
        const s = get();
        if (s.searchQuery !== searchQuery) return;
        analytics.librarySearchPerformed(searchQuery.trim().length, selectVisibleSaves(s).length);
      }, SEARCH_SETTLE_MS);
    },

    setPlatformFilter(platformFilter) {
      set({ platformFilter });
    },

    setStatusFilter(statusFilter) {
      set({ statusFilter });
    },

    clearFilters() {
      set({ searchQuery: '', platformFilter: [], statusFilter: [] });
    },

    async setSort(sort) {
      if (sort === get().sort) return;
      set({ sort });
      writeSortPreference(sort);
      analytics.librarySortChanged(sort);
      await get().load();
    },

    setViewMode(viewMode) {
      if (viewMode !== get().viewMode) analytics.libraryViewModeToggled(viewMode);
      set({ viewMode });
      writeViewPreference(viewMode);
    },

    restorePreferences() {
      set(readPreferences());
    },

    selectSave(id) {
      const previous = get().selectedSaveId;
      set({ selectedSaveId: id });
      // One 'opened' signal per opening, not per render (#14).
      if (!id || id === previous) return;
      void get().markOpened(id);
      const save = get().allSaves.find((sv) => sv.id === id);
      if (save) {
        analytics.saveOpened({
          save_id: id,
          platform: save.platform,
          ...(save.content_type ? { content_type: save.content_type } : {}),
        });
      }
    },

    setOnline(isOnline) {
      set({ isOnline });
    },

    async addSave(url) {
      try {
        const res = await api<Save & { duplicate?: boolean }>('/saves', {
          method: 'POST',
          body: { url, source_app: 'web' },
        });
        const { duplicate, ...save } = res;
        get().upsertSave(save);
        if (duplicate) {
          analytics.saveDuplicateDetected(save.platform);
          return { kind: 'duplicate', saveId: save.id };
        }
        analytics.saveCreated(save.platform);
        // Counted towards the month here too, so "saves left" stays right (PRD §8.1).
        const profile = get().profile;
        if (profile) set({ profile: { ...profile, items_saved_this_month: profile.items_saved_this_month + 1 } });
        return { kind: 'added', saveId: save.id };
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.code === 'SAVE_LIMIT_REACHED' || err.code === 'CATEGORY_LIMIT_REACHED') {
            // The web's paywall, for now: the limit message pointing to Pro.
            if (err.code === 'SAVE_LIMIT_REACHED') analytics.saveLimitReached(FREE_MONTHLY_SAVE_LIMIT);
            analytics.paywallViewed(err.code === 'SAVE_LIMIT_REACHED' ? 'save_limit' : 'category_limit');
            return { kind: 'limit', code: err.code, message: err.message };
          }
          if (err.code === 'RATE_LIMITED') return { kind: 'rate-limited' };
          if (err.isNetworkError) {
            return { kind: 'failed', message: "Couldn't reach Oshi. Check your connection and try again." };
          }
          if (err.code === 'VALIDATION_ERROR') return { kind: 'failed', message: "That link doesn't look right." };
        }
        return { kind: 'failed', message: "Couldn't save the link. Please try again." };
      }
    },

    showInfo(message) {
      toastCounter += 1;
      set({ toast: { kind: 'info', id: toastCounter, message } });
    },

    async setStatus(id, status) {
      const isSaved = await optimistic(
        id,
        { status },
        () => api(`/saves/${id}`, { method: 'PATCH', body: { status } }),
        "Couldn't update this Save.",
      );
      if (!isSaved) return;
      analytics.saveStatusChanged(id, status);
      void get().refreshCategories();
      // Done and skipped feed smart sort, as on the phone (API contract §7).
      if (status !== 'unread') {
        void api('/engagement/signal', { method: 'POST', body: { save_id: id, action: status } }).catch(() => {
          // Best-effort.
        });
      }
    },

    async moveToCategory(id, categoryId) {
      const category = get().categories.find((c) => c.id === categoryId);
      if (!category) return;
      const isSaved = await optimistic(
        id,
        { category: { id: category.id, name: category.name } },
        () => api(`/saves/${id}`, { method: 'PATCH', body: { category_id: categoryId } }),
        `Couldn't move it to ${category.name}.`,
      );
      if (!isSaved) return;
      analytics.saveCategoryChanged(id, category.name);
      void get().refreshCategories();
    },

    async saveNote(id, note) {
      const userNote = note.trim() === '' ? null : note;
      // The panel keeps the typed text and says so itself, so no toast here.
      const isSaved = await optimistic(
        id,
        { user_note: userNote },
        () => api(`/saves/${id}`, { method: 'PATCH', body: { user_note: userNote } }),
        null,
      );
      if (isSaved && userNote) analytics.saveNoteAdded(id);
      return isSaved;
    },

    async deleteSave(id) {
      const s = get();
      const index = s.allSaves.findIndex((sv) => sv.id === id);
      const save = s.allSaves[index];
      if (!save) return;

      toastCounter += 1;
      applyLive((st) => ({ allSaves: st.allSaves.filter((sv) => sv.id !== id) }));
      set((st) => ({
        selectedSaveId: st.selectedSaveId === id ? null : st.selectedSaveId,
        toast: { kind: 'undo', id: toastCounter, message: 'Save deleted', saveId: id },
      }));

      const request = api(`/saves/${id}`, { method: 'DELETE' }).then(
        () => true,
        (err: unknown) => {
          applyLive((st) => ({ allSaves: insertAt(st.allSaves, save, index) }));
          set({ toast: errorToast(failure(err, "Couldn't delete this Save.")) });
          return false;
        },
      );
      lastDeleted = { save, index, request };
      if (!(await request)) return;
      analytics.saveDeleted(id);
      void get().refreshCategories();
    },

    async undoDelete() {
      const entry = lastDeleted;
      lastDeleted = null;
      set({ toast: null });
      if (!entry) return;
      // Undo puts it back where it was, as it was. A restore sent before the
      // delete lands would find nothing to restore, so wait for the delete.
      const { id } = entry.save;
      undoingIds.add(id);
      applyLive((s) => ({ allSaves: insertAt(s.allSaves, entry.save, entry.index) }));
      try {
        if (!(await entry.request)) return; // The delete failed: it's already back.
        const restored = await api<Save>(`/saves/${id}/restore`, { method: 'POST' });
        // Back in its old place, even if a live echo got there first and put it on top.
        applyLive((s) => ({
          allSaves: insertAt(
            s.allSaves.filter((sv) => sv.id !== id),
            { ...entry.save, ...restored },
            entry.index,
          ),
        }));
        analytics.undoActionUsed('delete');
        void get().refreshCategories();
      } catch (err) {
        applyLive((s) => ({ allSaves: s.allSaves.filter((sv) => sv.id !== id) }));
        set({ toast: errorToast(failure(err, "Couldn't undo the delete.")) });
      } finally {
        undoingIds.delete(id);
      }
    },

    async retrySave(id) {
      const isSent = await optimistic(
        id,
        { processing_status: 'pending' },
        () => api(`/saves/${id}/retry`, { method: 'POST' }),
        "Couldn't retry this link.",
      );
      if (isSent) analytics.saveRetried(id);
    },

    async markOpened(id) {
      try {
        const res = await api<SignalResponse>('/engagement/signal', {
          method: 'POST',
          body: { save_id: id, action: 'opened' },
        });
        const profile = get().profile;
        if (profile && typeof res.streak_count === 'number') {
          set({ profile: { ...profile, streak_count: res.streak_count } });
        }
      } catch {
        // Engagement signals are best-effort, as on the phone.
      }
    },

    dismissToast() {
      set({ toast: null });
    },

    async createCategory(name, emoji) {
      try {
        const created = await api<Category>('/categories', { method: 'POST', body: { name: name.trim(), emoji } });
        applyLive((s) =>
          s.categories.some((c) => c.id === created.id) ? {} : { categories: [...s.categories, created] },
        );
        void get().refreshCategories();
        analytics.settingsCategoryCreated();
        return { kind: 'done', category: created };
      } catch (err) {
        return categoryFailure(err, "Couldn't create the Category.");
      }
    },

    async editCategory(id, changes) {
      const body = { ...changes, ...(changes.name !== undefined ? { name: changes.name.trim() } : {}) };
      try {
        const updated = await api<Category>(`/categories/${id}`, { method: 'PATCH', body });
        get().applyCategoryChange({ id, name: updated.name, emoji: updated.emoji });
        if (changes.name !== undefined) analytics.settingsCategoryRenamed();
        return { kind: 'done', category: updated };
      } catch (err) {
        return categoryFailure(err, "Couldn't save the changes.");
      }
    },

    async deleteCategory(id) {
      const s = get();
      const index = s.categories.findIndex((c) => c.id === id);
      const category = s.categories[index];
      if (!category || isOtherCategory(category)) return;
      // The server moves its Saves to Other (found by name), as here.
      const other = s.categories.find(isOtherCategory) ?? null;
      const otherRef = other ? { id: other.id, name: other.name } : null;
      const movedIds = new Set(s.allSaves.filter((sv) => sv.category?.id === id).map((sv) => sv.id));

      applyLive((st) => {
        const remaining = st.categories.filter((c) => c.id !== id);
        return {
          ...withoutMissingCategory(
            st,
            other ? withCounts(remaining, other.id, category.total_count, category.unread_count) : remaining,
          ),
          allSaves: st.allSaves.map((sv) => (sv.category?.id === id ? { ...sv, category: otherRef } : sv)),
        };
      });

      try {
        await api(`/categories/${id}`, { method: 'DELETE' });
        analytics.settingsCategoryDeleted();
      } catch (err) {
        // Already gone (deleted on another device): nothing to put back.
        if (!(err instanceof ApiError && err.code === 'NOT_FOUND')) {
          applyLive((st) => {
            if (st.categories.some((c) => c.id === id)) return {};
            const back = [...(other ? withCounts(st.categories, other.id, -category.total_count, -category.unread_count) : st.categories)];
            back.splice(Math.min(index, back.length), 0, category);
            return {
              categories: back,
              allSaves: st.allSaves.map((sv) =>
                movedIds.has(sv.id) && sv.category?.id === otherRef?.id
                  ? { ...sv, category: { id: category.id, name: category.name } }
                  : sv,
              ),
            };
          });
          set({ toast: errorToast(failure(err, `Couldn't delete ${category.name}.`)) });
        }
      }
      void get().refreshCategories();
    },

    async moveCategory(id, direction) {
      const before = get().categories;
      const index = before.findIndex((c) => c.id === id);
      const moved = before[index];
      const neighbour = before[direction === 'up' ? index - 1 : index + 1];
      if (!moved || !neighbour) return;

      // The phone's rule: swap the two sort_order values, so every other
      // Category keeps its stored place. If the two are equal (two made at
      // once), a swap would change nothing, so number the whole list instead.
      const orders = new Map<string, number>();
      if (moved.sort_order !== neighbour.sort_order) {
        orders.set(moved.id, neighbour.sort_order);
        orders.set(neighbour.id, moved.sort_order);
      } else {
        const wanted = [...before];
        wanted.splice(index, 1);
        wanted.splice(before.indexOf(neighbour), 0, moved);
        wanted.forEach((c, i) => {
          if (c.sort_order !== i) orders.set(c.id, i);
        });
      }
      const previous = new Map([...orders.keys()].map((cid) => [cid, before.find((c) => c.id === cid)?.sort_order ?? 0]));

      applyLive((s) => ({ categories: withSortOrders(s.categories, orders) }));
      try {
        await Promise.all(
          [...orders].map(([cid, order]) => api(`/categories/${cid}`, { method: 'PATCH', body: { sort_order: order } })),
        );
        analytics.settingsCategoryReordered();
      } catch (err) {
        applyLive((s) => ({ categories: withSortOrders(s.categories, previous) }));
        set({ toast: errorToast(failure(err, `Couldn't move ${moved.name}.`)) });
        // One of the two may have gone through: the server's order wins.
        void get().refreshCategories();
      }
    },

    async saveDisplayName(name) {
      try {
        const updated = await api<Partial<Profile>>('/users/me', { method: 'PATCH', body: { display_name: name.trim() } });
        set((s) => (s.profile ? { profile: { ...s.profile, ...updated } } : {}));
        analytics.settingsDisplayNameChanged();
        return { kind: 'done' };
      } catch (err) {
        return settingsFailure(err, "Couldn't save your name.");
      }
    },

    async setAnalyticsOptOut(isOptedOut) {
      const before = get().profile?.analytics_opt_out ?? false;
      set((s) => (s.profile ? { profile: { ...s.profile, analytics_opt_out: isOptedOut } } : {}));
      try {
        await api('/users/me', { method: 'PATCH', body: { analytics_opt_out: isOptedOut } });
        // Switching off sends nothing: the switch itself stops events (lib/analytics.ts).
        if (!isOptedOut) analytics.settingsAnalyticsOptedIn();
        return { kind: 'done' };
      } catch (err) {
        set((s) => (s.profile ? { profile: { ...s.profile, analytics_opt_out: before } } : {}));
        return settingsFailure(err, "Couldn't save that choice.");
      }
    },

    async uploadAvatar(photo) {
      const form = new FormData();
      form.append('avatar', photo, 'profile.jpg');
      try {
        const { avatar_url } = await api<{ avatar_url: string }>('/users/avatar', { method: 'POST', body: form });
        set((s) => (s.profile ? { profile: { ...s.profile, avatar_url } } : {}));
        analytics.settingsAvatarUploaded();
        return { kind: 'done' };
      } catch (err) {
        if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
          return { kind: 'failed', message: "Oshi couldn't use that photo. Please try another one." };
        }
        return settingsFailure(err, "Couldn't upload your photo.");
      }
    },

    async saveReminders(changes) {
      try {
        const saved = await api<ReminderSettingsResponse>('/notifications/settings', { method: 'PATCH', body: changes });
        set((s) => (s.profile ? { profile: { ...s.profile, ...saved } } : {}));
        const local = parseLocalTime(utcTimetzToLocal(saved.reminder_time));
        if (local) analytics.settingsReminderSaved(local.hour, saved.reminder_days.length);
        return { kind: 'done' };
      } catch (err) {
        return settingsFailure(err, "Couldn't save your reminders.", 'The Morning Digest comes with Oshi Pro.');
      }
    },

    async setCategoryReminder(id, time) {
      const name = get().categories.find((c) => c.id === id)?.name ?? 'this Category';
      try {
        await api<Category>(`/categories/${id}`, { method: 'PATCH', body: { reminder_override_time: time } });
        applyLive((s) => ({
          categories: s.categories.map((c) => (c.id === id ? { ...c, reminder_override_time: time } : c)),
        }));
        return { kind: 'done' };
      } catch (err) {
        return settingsFailure(
          err,
          `Couldn't save the reminder for ${name}.`,
          'Category reminder times come with Oshi Pro.',
        );
      }
    },

    async deleteAccount() {
      try {
        await api('/users/me', { method: 'DELETE' });
        analytics.accountDeletionConfirmed();
        return { kind: 'done' };
      } catch (err) {
        // Already waiting to be deleted (another device got there first): the same outcome.
        if (err instanceof ApiError && err.code === 'NOT_FOUND') return { kind: 'done' };
        return settingsFailure(err, "Couldn't delete your account.");
      }
    },

    async restoreAccount() {
      try {
        const restored = await api<Partial<Profile>>('/users/me/restore', { method: 'POST' });
        set((s) => {
          if (!s.profile) return {};
          const { account_deleted_at: _deleted, purge_after: _purge, ...rest } = s.profile;
          return { profile: { ...rest, ...restored } };
        });
        void get().load();
        analytics.accountRestored();
        return { kind: 'done' };
      } catch (err) {
        if (err instanceof ApiError && err.code === 'NOT_FOUND') {
          return { kind: 'failed', message: 'This account can no longer be restored: its 30 days have passed.' };
        }
        return settingsFailure(err, "Couldn't restore your account.");
      }
    },

    upsertSave(save) {
      applyLive((s) => {
        const exists = s.allSaves.some((sv) => sv.id === save.id);
        return {
          allSaves: exists
            ? s.allSaves.map((sv) => (sv.id === save.id ? { ...sv, ...save } : sv))
            : [save, ...s.allSaves],
        };
      });
    },

    removeSave(id) {
      if (undoingIds.has(id)) return;
      applyLive((s) =>
        s.allSaves.some((sv) => sv.id === id) ? { allSaves: s.allSaves.filter((sv) => sv.id !== id) } : {},
      );
    },

    applyCategoryChange({ id, name, emoji }) {
      applyLive((s) => ({
        categories: s.categories.map((c) => (c.id === id ? { ...c, name, emoji } : c)),
        allSaves: s.allSaves.map((sv) => (sv.category?.id === id ? { ...sv, category: { id, name } } : sv)),
      }));
    },

    removeCategory(id) {
      applyLive((s) => withoutMissingCategory(s, s.categories.filter((c) => c.id !== id)));
    },

    reset() {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = null;
      changesDuringLoad = [];
      lastDeleted = null;
      undoingIds.clear();
      // Sort and view are this browser's, not the person's: keep them.
      set((s) => ({ ...initialState, sort: s.sort, viewMode: s.viewMode }));
    },
  };
});

/** The Saves to show: the open Category's (or all), narrowed by search and filters (#16). */
export function selectVisibleSaves(
  s: Pick<LibraryState, 'allSaves' | 'activeCategoryId' | 'searchQuery' | 'platformFilter' | 'statusFilter'>,
): Save[] {
  return filterSaves(s.allSaves, s);
}

/** Pro and Trial accounts see the AI's tags (#14); the same test the server uses. */
export function hasProFeatures(profile: Profile | null): boolean {
  return profile?.subscription_status === 'pro' || profile?.subscription_status === 'trial';
}
