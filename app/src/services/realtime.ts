/**
 * Supabase Realtime — live Sync of Saves and Categories (API Contract §8, #10).
 *
 * This module owns the one app-wide `postgres_changes` channel (ADR-0013).
 * Every insert, update and delete on the signed-in person's `saves` and
 * `categories` rows arrives here, whichever device or app made it (the other
 * phone, the web app, the AI worker, the nightly purge), and is routed into
 * savesStore, which re-derives the visible list in one place (ADR-0012):
 *
 *   saves INSERT                → upsertSave (a Save added on another device)
 *   saves UPDATE, deleted_at set   → removeSave (soft delete)
 *   saves UPDATE, deleted_at clear → upsertSave (edit, AI finished, or undo)
 *   saves DELETE                → removeSave (nightly purge)
 *   categories INSERT/UPDATE/DELETE → applyCategoryChange / removeCategory,
 *                                  then a debounced category refresh
 *   users UPDATE (own row)      → a debounced authStore.refreshProfile (#26)
 *
 * The account row changes when either app changes the plan, Streak, name,
 * photo, reminders, Morning Digest or analytics choice (Account data). The
 * row isn't used as it comes: GET /users/me works out what the app shows (a
 * lapsed Streak, a pending deletion), so the profile is re-read instead.
 * Device preferences (theme, sort) stay on the phone and never come here.
 *
 * Row-level security means Supabase only sends a person their own rows. The
 * user_id filter on inserts and updates saves Supabase that check per event.
 * Deletes can't be filtered and carry only the row id, so an id we don't hold
 * is ignored. Category counts are re-read from the API (debounced) whenever a
 * change moves them, rather than recomputed here.
 *
 * The publication must include saves, categories and users:
 * backend/prisma/manual-migrations/20261202_realtime_sync.sql (ADR-0020).
 */
import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js';

import { supabase } from './supabase';
import { useAuthStore } from '../store/authStore';
import { useSavesStore } from '../store/savesStore';
import type { CategoryData } from '../store/savesStore';
import type { SaveData } from '../components/OshiCard';

/** A `saves` row as Realtime delivers it: every column, nulls included. */
export interface SaveRow {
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
  processing_status: string;
  status: string;
  user_note: string | null;
  saved_at: string;
  link_status: string;
  deleted_at: string | null;
}

/** A `categories` row as Realtime delivers it. */
export interface CategoryRow {
  id: string;
  user_id: string;
  name: string;
  emoji: string;
  sort_order: number;
  is_system_default: boolean;
  reminder_override_time: string | null;
}

/** Bursts (a bulk action, a Category delete moving many Saves) end in one count refresh. */
const COUNT_REFRESH_DEBOUNCE_MS = 600;
/** A burst of account writes (a Save, then its Streak) ends in one profile read. */
const PROFILE_REFRESH_DEBOUNCE_MS = 600;

let channel: RealtimeChannel | null = null;
/** Set once the channel first joins; a later join is a reconnect that may have missed events. */
let hasJoined = false;
let countRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let profileRefreshTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleCountRefresh(): void {
  if (countRefreshTimer) clearTimeout(countRefreshTimer);
  countRefreshTimer = setTimeout(() => {
    countRefreshTimer = null;
    void useSavesStore.getState().fetchCategories();
  }, COUNT_REFRESH_DEBOUNCE_MS);
}

function scheduleProfileRefresh(): void {
  if (profileRefreshTimer) clearTimeout(profileRefreshTimer);
  profileRefreshTimer = setTimeout(() => {
    profileRefreshTimer = null;
    void useAuthStore.getState().refreshProfile();
  }, PROFILE_REFRESH_DEBOUNCE_MS);
}

/** True when the row's id is present (Realtime sends `{}` for an empty old record). */
function hasId<T extends { id: string }>(row: Partial<T>): row is Partial<T> & { id: string } {
  return typeof row.id === 'string' && row.id.length > 0;
}

/** The Save as the Library holds it, or null when its Category isn't known locally yet. */
function toSave(row: SaveRow, existing: SaveData | undefined): SaveData | null {
  const { categories } = useSavesStore.getState();
  const local = row.category_id === null ? undefined : categories.find((c) => c.id === row.category_id);
  const category = local ? { id: local.id, name: local.name } : existing?.category;
  if (!category || (row.category_id !== null && category.id !== row.category_id)) return null;

  return {
    id: row.id,
    url: row.url,
    title: row.title,
    summary: row.summary,
    thumbnail_url: row.thumbnail_url,
    platform: (row.platform ?? 'other') as SaveData['platform'],
    content_type: row.content_type as SaveData['content_type'],
    category,
    tags: Array.isArray(row.tags) ? row.tags.filter((t): t is string => typeof t === 'string') : [],
    creator_name: row.creator_name,
    estimated_time_seconds: row.estimated_time_seconds,
    processing_status: row.processing_status as SaveData['processing_status'],
    status: row.status as SaveData['status'],
    link_status: row.link_status as SaveData['link_status'],
    saved_at: row.saved_at,
    ai_confidence_score: row.ai_confidence_score,
    user_note: row.user_note,
  };
}

/** Whether moving from `before` to `after` changes any Category's unread or total count. */
function movesCounts(before: SaveData | undefined, after: SaveData): boolean {
  if (!before) return true;
  return (
    before.status !== after.status ||
    before.category?.id !== after.category?.id ||
    (before.processing_status !== 'complete' && after.processing_status === 'complete')
  );
}

function handleSaveRow(row: SaveRow): void {
  const store = useSavesStore.getState();
  const existing = store.allSaves.find((s) => s.id === row.id);

  if (row.deleted_at !== null) {
    if (!existing) return;
    store.removeSave(row.id);
    scheduleCountRefresh();
    return;
  }

  const save = toSave(row, existing);
  if (save) {
    store.upsertSave(save);
    if (movesCounts(existing, save)) scheduleCountRefresh();
    return;
  }

  // The Save points at a Category this phone hasn't loaded yet (just made on
  // another device). Load Categories, then try once more; if it still can't be
  // placed, reload the whole Library, the canonical path.
  void store.fetchCategories().then(() => {
    const latest = useSavesStore.getState();
    const placed = toSave(row, latest.allSaves.find((s) => s.id === row.id));
    if (placed) {
      latest.upsertSave(placed);
      scheduleCountRefresh();
    } else {
      void latest.fetchSaves({ refresh: true });
    }
  });
}

function onSaveChange(payload: RealtimePostgresChangesPayload<SaveRow>): void {
  if (payload.eventType === 'DELETE') {
    if (!hasId(payload.old)) return;
    const store = useSavesStore.getState();
    if (!store.allSaves.some((s) => s.id === payload.old.id)) return;
    store.removeSave(payload.old.id);
    scheduleCountRefresh();
    return;
  }
  handleSaveRow(payload.new);
}

function onCategoryChange(payload: RealtimePostgresChangesPayload<CategoryRow>): void {
  const store = useSavesStore.getState();
  if (payload.eventType === 'DELETE') {
    if (!hasId(payload.old)) return;
    // The server moved its Saves to "Other"; those arrive as their own updates.
    store.removeCategory(payload.old.id);
  } else {
    const { id, name, emoji } = payload.new;
    const change: Pick<CategoryData, 'id' | 'name' | 'emoji'> = { id, name, emoji };
    store.applyCategoryChange(change);
  }
  // New Categories, order changes, slugs and counts come from the API.
  scheduleCountRefresh();
}

/**
 * Subscribe to every change to this person's Saves and Categories and route
 * it into savesStore. Idempotent: an existing subscription is replaced.
 */
export function subscribeToLiveUpdates(userId: string): void {
  unsubscribeFromLiveUpdates();
  const ownRows = `user_id=eq.${userId}`;

  channel = supabase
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
      if (!hasJoined) {
        hasJoined = true;
        return;
      }
      // Rejoined after a dropped connection: changes made meanwhile weren't
      // delivered, so reload once (the foreground refresh covers app sleep).
      const store = useSavesStore.getState();
      void store.fetchSaves({ refresh: true });
      void store.fetchCategories();
      void useAuthStore.getState().refreshProfile();
    });
}

/** Tear down the subscription (screen unmount / sign-out). */
export function unsubscribeFromLiveUpdates(): void {
  hasJoined = false;
  if (countRefreshTimer) {
    clearTimeout(countRefreshTimer);
    countRefreshTimer = null;
  }
  if (profileRefreshTimer) {
    clearTimeout(profileRefreshTimer);
    profileRefreshTimer = null;
  }
  if (channel) {
    void supabase.removeChannel(channel);
    channel = null;
  }
}
