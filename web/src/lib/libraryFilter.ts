/**
 * Finding things in the web Library (#16): the same search and filter rules
 * as the phone's savesStore.applyFilter (PRD §3.3.8), plus the sort and view
 * Device preferences, which live in this browser only.
 */
import type { Save, SaveStatus } from './types';

export type SortOption = 'ai_recommended' | 'recent' | 'oldest' | 'shortest' | 'manual';
export type ViewMode = 'grid' | 'list';

/** Worded as on the phone's SortPicker. */
export const SORT_OPTIONS: { value: SortOption; label: string }[] = [
  { value: 'ai_recommended', label: 'AI Recommended' },
  { value: 'recent', label: 'Most Recent' },
  { value: 'oldest', label: 'Oldest First' },
  { value: 'shortest', label: 'Shortest First' },
  { value: 'manual', label: 'Manual Order' },
];

export const STATUS_OPTIONS: { value: SaveStatus; label: string }[] = [
  { value: 'unread', label: 'Unread' },
  { value: 'done', label: 'Done' },
  { value: 'skipped', label: 'Skipped' },
];

export interface LibraryFilter {
  activeCategoryId: string | null;
  searchQuery: string;
  /** Empty: every platform */
  platformFilter: string[];
  /** Empty: every status */
  statusFilter: SaveStatus[];
}

/** Whether a Save matches the search: title, creator, summary, note, tags or link. */
export function matchesSearch(save: Save, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const fields = [save.title, save.creator_name, save.summary, save.user_note, save.url, ...save.tags];
  return fields.some((field) => typeof field === 'string' && field.toLowerCase().includes(q));
}

/**
 * The Saves to show. A search covers every Category, whichever one is open;
 * platform and status each apply only when something is chosen.
 */
export function filterSaves(allSaves: Save[], f: LibraryFilter): Save[] {
  const q = f.searchQuery.trim();
  const platforms = new Set(f.platformFilter);
  const statuses = new Set(f.statusFilter);
  if (!q && !f.activeCategoryId && platforms.size === 0 && statuses.size === 0) return allSaves;
  return allSaves.filter(
    (save) =>
      (q ? matchesSearch(save, q) : !f.activeCategoryId || save.category?.id === f.activeCategoryId) &&
      (platforms.size === 0 || platforms.has(save.platform)) &&
      (statuses.size === 0 || statuses.has(save.status)),
  );
}

export function hasActiveFilters(f: Pick<LibraryFilter, 'platformFilter' | 'statusFilter'>): boolean {
  return f.platformFilter.length > 0 || f.statusFilter.length > 0;
}

/**
 * Split text into plain and matching parts, for highlighting a search
 * (case-insensitive, every occurrence).
 */
export function splitForHighlight(text: string, query: string): { text: string; isMatch: boolean }[] {
  const q = query.trim().toLowerCase();
  if (!q) return [{ text, isMatch: false }];
  const parts: { text: string; isMatch: boolean }[] = [];
  const lower = text.toLowerCase();
  let from = 0;
  for (let at = lower.indexOf(q); at !== -1; at = lower.indexOf(q, from)) {
    if (at > from) parts.push({ text: text.slice(from, at), isMatch: false });
    parts.push({ text: text.slice(at, at + q.length), isMatch: true });
    from = at + q.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from), isMatch: false });
  return parts;
}

/** A short piece of `text` around the first match, for showing why a note matched. */
export function snippetAround(text: string, query: string, radius = 60): string {
  const at = text.toLowerCase().indexOf(query.trim().toLowerCase());
  if (at === -1) return text.slice(0, radius * 2);
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + query.trim().length + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

// ── Device preferences (this browser only, never the server) ─────────────────

const SORT_KEY = 'oshi.library.sort';
const VIEW_KEY = 'oshi.library.view';

export interface Preferences {
  sort: SortOption;
  viewMode: ViewMode;
}

export const DEFAULT_PREFERENCES: Preferences = { sort: 'ai_recommended', viewMode: 'grid' };

function readItem(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null; // Storage blocked (private mode, strict settings): use the defaults.
  }
}

function writeItem(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Not remembered this time; the choice still applies until the tab closes.
  }
}

export function readPreferences(): Preferences {
  const sort = readItem(SORT_KEY);
  const view = readItem(VIEW_KEY);
  return {
    sort: SORT_OPTIONS.some((o) => o.value === sort) ? (sort as SortOption) : DEFAULT_PREFERENCES.sort,
    viewMode: view === 'list' || view === 'grid' ? view : DEFAULT_PREFERENCES.viewMode,
  };
}

export function writeSortPreference(sort: SortOption): void {
  writeItem(SORT_KEY, sort);
}

export function writeViewPreference(viewMode: ViewMode): void {
  writeItem(VIEW_KEY, viewMode);
}
