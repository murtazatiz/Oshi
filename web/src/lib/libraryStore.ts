'use client';

/**
 * The web Library's state: every Save and Category, the open Category, and
 * whether the browser is online. The same model as the phone's savesStore
 * (ADR-0001): fetch everything once, filter in memory, and never clear the
 * list before a fetch has succeeded (ADR-0002).
 *
 * Live changes from Realtime (lib/realtime.ts) arrive as upsertSave /
 * removeSave / applyCategoryChange / removeCategory. A change that lands while
 * a full load is in flight is replayed on top of that load's result, so a
 * slower, older response can't wipe out a newer live change.
 */
import { create } from 'zustand';
import { api, ApiError } from './api';
import type { Category, ListCategoriesResponse, ListSavesResponse, Save } from './types';

export type LoadState = 'loading' | 'ready' | 'error';

export interface LibraryState {
  allSaves: Save[];
  categories: Category[];
  loadState: LoadState;
  /** The last load's error, kept while older data is still on screen */
  errorMessage: string | null;
  /** null = All saves */
  activeCategoryId: string | null;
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
  setActiveCategory: (id: string | null) => void;
  setOnline: (isOnline: boolean) => void;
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
  isOnline: true,
  loadedAt: 0,
};

/** Live changes received while a full load is in flight, replayed onto its result. */
let changesDuringLoad: Change[] = [];
let loadsInFlight = 0;

function withoutMissingCategory(s: LibraryState, categories: Category[]): Partial<LibraryState> {
  return s.activeCategoryId && !categories.some((c) => c.id === s.activeCategoryId)
    ? { categories, activeCategoryId: null }
    : { categories };
}

export const useLibraryStore = create<LibraryStore>((set) => {
  /** Apply a live change now, and again after any in-flight load lands. */
  function applyLive(change: Change): void {
    set((s) => change(s));
    if (loadsInFlight > 0) changesDuringLoad.push(change);
  }

  return {
    ...initialState,

    async load(opts) {
      loadsInFlight += 1;
      if (loadsInFlight === 1) changesDuringLoad = [];
      const signal = opts?.signal;
      try {
        const [savesRes, categoriesRes] = await Promise.all([
          api<ListSavesResponse>('/saves', {
            query: { sort: 'ai_recommended', limit: 500 },
            ...(signal ? { signal } : {}),
          }),
          api<ListCategoriesResponse>('/categories', signal ? { signal } : {}),
        ]);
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

    setActiveCategory(id) {
      set({ activeCategoryId: id });
    },

    setOnline(isOnline) {
      set({ isOnline });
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
      set({ ...initialState });
    },
  };
});

/** The Saves to show: all of them, or the open Category's. */
export function selectVisibleSaves(s: Pick<LibraryState, 'allSaves' | 'activeCategoryId'>): Save[] {
  return s.activeCategoryId ? s.allSaves.filter((sv) => sv.category?.id === s.activeCategoryId) : s.allSaves;
}
