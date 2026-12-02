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
 * retrySave) are optimistic: the screen changes at once, the request follows,
 * and a failure puts back exactly the fields it changed and shows a friendly
 * message (ADR-0002's spirit: never lose what's on screen).
 */
import { create } from 'zustand';
import type { AddOutcome } from './addLinks';
import { api, ApiError } from './api';
import {
  DEFAULT_PREFERENCES,
  filterSaves,
  readPreferences,
  type SortOption,
  type ViewMode,
  writeSortPreference,
  writeViewPreference,
} from './libraryFilter';
import type {
  Category,
  ListCategoriesResponse,
  ListSavesResponse,
  Profile,
  Save,
  SaveStatus,
  SignalResponse,
} from './types';

export type LoadState = 'loading' | 'ready' | 'error';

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
  loadProfile: () => Promise<void>;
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
      } catch {
        // Plan-dependent extras (tags) stay hidden until it loads.
      }
    },

    setActiveCategory(id) {
      set({ activeCategoryId: id, searchQuery: '' });
    },

    setSearchQuery(searchQuery) {
      set({ searchQuery });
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
      await get().load();
    },

    setViewMode(viewMode) {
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
      if (id && id !== previous) void get().markOpened(id);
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
        if (duplicate) return { kind: 'duplicate', saveId: save.id };
        // Counted towards the month here too, so "saves left" stays right (PRD §8.1).
        const profile = get().profile;
        if (profile) set({ profile: { ...profile, items_saved_this_month: profile.items_saved_this_month + 1 } });
        return { kind: 'added', saveId: save.id };
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.code === 'SAVE_LIMIT_REACHED' || err.code === 'CATEGORY_LIMIT_REACHED') {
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
      if (isSaved) void get().refreshCategories();
    },

    async saveNote(id, note) {
      const userNote = note.trim() === '' ? null : note;
      // The panel keeps the typed text and says so itself, so no toast here.
      return optimistic(
        id,
        { user_note: userNote },
        () => api(`/saves/${id}`, { method: 'PATCH', body: { user_note: userNote } }),
        null,
      );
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
      if (await request) void get().refreshCategories();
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
        void get().refreshCategories();
      } catch (err) {
        applyLive((s) => ({ allSaves: s.allSaves.filter((sv) => sv.id !== id) }));
        set({ toast: errorToast(failure(err, "Couldn't undo the delete.")) });
      } finally {
        undoingIds.delete(id);
      }
    },

    async retrySave(id) {
      await optimistic(
        id,
        { processing_status: 'pending' },
        () => api(`/saves/${id}/retry`, { method: 'POST' }),
        "Couldn't retry this link.",
      );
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
