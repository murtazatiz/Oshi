'use client';

/**
 * Live Sync for the web app: the same Realtime channel and rules as the
 * phone's services/realtime.ts (API contract §8), routed into libraryStore.
 *
 *   saves INSERT, or UPDATE with deleted_at empty → upsertSave
 *   saves UPDATE with deleted_at set, or DELETE   → removeSave
 *   categories UPDATE → applyCategoryChange; DELETE → removeCategory
 *   anything that moves a count → one debounced GET /categories
 *   users UPDATE (this person's own row) → one debounced GET /users/me (#26)
 *
 * The account row changes when either app changes the plan, Streak, name,
 * photo, reminders, Morning Digest or analytics choice. The row itself isn't
 * used: GET /users/me works out what the apps show (a lapsed Streak, the
 * plan's banners), so the account is re-read instead. Device preferences
 * (theme, view, sort) live in this browser and never come through here.
 *
 * A browser tab can sleep or lose its connection, and Realtime doesn't replay
 * what it missed. So the Library reloads when the channel rejoins, when the
 * tab becomes visible again, and when the browser comes back online. Offline,
 * libraryStore.isOnline is false: the banner shows and actions are disabled
 * (there is no offline queue on the web, ADR-0027).
 */
import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { getSupabase } from './supabase/client';
import { useLibraryStore } from './libraryStore';
import type { Category, LinkStatus, ProcessingStatus, Save, SaveStatus } from './types';

/** A `saves` row as Realtime delivers it: every column, nulls included. */
interface SaveRow {
  id: string;
  user_id: string;
  category_id: string | null;
  url: string;
  title: string | null;
  summary: string | null;
  thumbnail_url: string | null;
  platform: string | null;
  content_type: string | null;
  tags: unknown;
  creator_name: string | null;
  estimated_time_seconds: number | null;
  ai_confidence_score: number | null;
  processing_status: ProcessingStatus;
  status: SaveStatus;
  user_note: string | null;
  saved_at: string;
  link_status: LinkStatus;
  deleted_at: string | null;
}

/** A `categories` row as Realtime delivers it. */
interface CategoryRow {
  id: string;
  user_id: string;
  name: string;
  emoji: string;
  sort_order: number;
  is_system_default: boolean;
}

const COUNT_REFRESH_DEBOUNCE_MS = 600;
/** A burst of account writes (a Save, then its Streak) ends in one profile load. */
const PROFILE_REFRESH_DEBOUNCE_MS = 600;
/** A tab that was hidden for less than this was connected throughout; skip the reload. */
const VISIBLE_RELOAD_AFTER_MS = 5_000;

function hasId<T extends { id: string }>(row: Partial<T>): row is Partial<T> & { id: string } {
  return typeof row.id === 'string' && row.id.length > 0;
}

/** The Save as the Library holds it, or null when its Category isn't loaded yet. */
function toSave(row: SaveRow, existing: Save | undefined): Save | null {
  const { categories } = useLibraryStore.getState();
  let category: Save['category'] = null;
  if (row.category_id !== null) {
    const local = categories.find((c) => c.id === row.category_id);
    if (local) category = { id: local.id, name: local.name };
    else if (existing?.category?.id === row.category_id) category = existing.category;
    else return null;
  }
  return {
    id: row.id,
    url: row.url,
    title: row.title,
    summary: row.summary,
    thumbnail_url: row.thumbnail_url,
    platform: row.platform ?? 'other',
    content_type: row.content_type,
    category,
    tags: Array.isArray(row.tags) ? row.tags.filter((t): t is string => typeof t === 'string') : [],
    creator_name: row.creator_name,
    estimated_time_seconds: row.estimated_time_seconds,
    processing_status: row.processing_status,
    status: row.status,
    link_status: row.link_status,
    saved_at: row.saved_at,
    ai_confidence_score: row.ai_confidence_score,
    user_note: row.user_note,
  };
}

/** Whether going from `before` to `after` changes any Category's counts. */
function movesCounts(before: Save | undefined, after: Save): boolean {
  if (!before) return true;
  return (
    before.status !== after.status ||
    before.category?.id !== after.category?.id ||
    (before.processing_status !== 'complete' && after.processing_status === 'complete')
  );
}

/**
 * Start live updates for this person. Returns the function that stops them
 * (unmount or sign-out).
 */
export function startLiveUpdates(userId: string): () => void {
  const supabase = getSupabase();
  const store = useLibraryStore.getState;
  let countTimer: ReturnType<typeof setTimeout> | null = null;
  let profileTimer: ReturnType<typeof setTimeout> | null = null;
  let hasJoined = false;
  let hiddenSince: number | null = null;

  function scheduleCountRefresh(): void {
    if (countTimer) clearTimeout(countTimer);
    countTimer = setTimeout(() => {
      countTimer = null;
      void store().refreshCategories();
    }, COUNT_REFRESH_DEBOUNCE_MS);
  }

  function scheduleProfileRefresh(): void {
    if (profileTimer) clearTimeout(profileTimer);
    profileTimer = setTimeout(() => {
      profileTimer = null;
      void store().loadProfile();
    }, PROFILE_REFRESH_DEBOUNCE_MS);
  }

  function catchUp(): void {
    if (!navigator.onLine) return;
    void store().load();
    // The account too: a Streak counted on the phone, or one that lapsed overnight (#23).
    void store().loadProfile();
  }

  function placeSave(row: SaveRow): void {
    const existing = store().allSaves.find((s) => s.id === row.id);
    const save = toSave(row, existing);
    if (save) {
      store().upsertSave(save);
      if (movesCounts(existing, save)) scheduleCountRefresh();
      return;
    }
    // Its Category was made on another device and isn't loaded yet.
    void store()
      .refreshCategories()
      .then(() => {
        const placed = toSave(row, store().allSaves.find((s) => s.id === row.id));
        if (placed) {
          store().upsertSave(placed);
          scheduleCountRefresh();
        } else {
          catchUp();
        }
      });
  }

  function onSaveChange(payload: RealtimePostgresChangesPayload<SaveRow>): void {
    if (payload.eventType === 'DELETE') {
      if (!hasId(payload.old) || !store().allSaves.some((s) => s.id === payload.old.id)) return;
      store().removeSave(payload.old.id);
      scheduleCountRefresh();
      return;
    }
    const row = payload.new;
    if (row.deleted_at !== null) {
      if (!store().allSaves.some((s) => s.id === row.id)) return;
      store().removeSave(row.id);
      scheduleCountRefresh();
      return;
    }
    placeSave(row);
  }

  function onCategoryChange(payload: RealtimePostgresChangesPayload<CategoryRow>): void {
    if (payload.eventType === 'DELETE') {
      if (!hasId(payload.old)) return;
      store().removeCategory(payload.old.id);
    } else {
      const change: Pick<Category, 'id' | 'name' | 'emoji'> = {
        id: payload.new.id,
        name: payload.new.name,
        emoji: payload.new.emoji,
      };
      store().applyCategoryChange(change);
    }
    scheduleCountRefresh();
  }

  const ownRows = `user_id=eq.${userId}`;
  const channel: RealtimeChannel = supabase
    .channel(`library-sync:${userId}`)
    .on<SaveRow>('postgres_changes', { event: 'INSERT', schema: 'public', table: 'saves', filter: ownRows }, onSaveChange)
    .on<SaveRow>('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'saves', filter: ownRows }, onSaveChange)
    .on<SaveRow>('postgres_changes', { event: 'DELETE', schema: 'public', table: 'saves' }, onSaveChange)
    .on<CategoryRow>('postgres_changes', { event: 'INSERT', schema: 'public', table: 'categories', filter: ownRows }, onCategoryChange)
    .on<CategoryRow>('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'categories', filter: ownRows }, onCategoryChange)
    .on<CategoryRow>('postgres_changes', { event: 'DELETE', schema: 'public', table: 'categories' }, onCategoryChange)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'users', filter: `id=eq.${userId}` }, scheduleProfileRefresh)
    .subscribe((status) => {
      if (status !== 'SUBSCRIBED') return;
      // The first join follows the initial load; a later one is a reconnect
      // that may have missed changes.
      if (hasJoined) catchUp();
      hasJoined = true;
    });

  function onVisibilityChange(): void {
    if (document.visibilityState === 'hidden') {
      hiddenSince = Date.now();
      return;
    }
    const wasHiddenFor = hiddenSince === null ? 0 : Date.now() - hiddenSince;
    hiddenSince = null;
    if (wasHiddenFor >= VISIBLE_RELOAD_AFTER_MS) catchUp();
  }
  function onOnline(): void {
    store().setOnline(true);
    catchUp();
  }
  function onOffline(): void {
    store().setOnline(false);
  }

  store().setOnline(navigator.onLine);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);

  return () => {
    if (countTimer) clearTimeout(countTimer);
    if (profileTimer) clearTimeout(profileTimer);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    void supabase.removeChannel(channel);
  };
}
