/**
 * Response shapes from the Express API, written from API_CONTRACT.md.
 * The phone app keeps its own copy of the same contract (ADR-0027: no shared
 * code package) — when the contract changes, update both.
 */

export type ProcessingStatus = 'pending' | 'processing' | 'complete' | 'failed';
export type SaveStatus = 'unread' | 'done' | 'skipped';
export type LinkStatus = 'active' | 'unavailable' | 'private';

export interface Save {
  id: string;
  url: string;
  title?: string | null;
  summary?: string | null;
  thumbnail_url?: string | null;
  platform: string;
  content_type?: string | null;
  category?: { id: string; name: string } | null;
  tags: string[];
  creator_name?: string | null;
  estimated_time_seconds?: number | null;
  processing_status: ProcessingStatus;
  status: SaveStatus;
  link_status?: LinkStatus | null;
  saved_at: string;
  ai_confidence_score?: number | null;
  user_note?: string | null;
}

export interface Category {
  id: string;
  name: string;
  emoji?: string | null;
  sort_order: number;
  is_system_default: boolean;
  unread_count: number;
  total_count: number;
  reminder_override_time?: string | null;
}

export interface ListSavesResponse {
  saves: Save[];
  next_cursor: string | null;
  total_count: number;
  has_more: boolean;
}

export interface ListCategoriesResponse {
  categories: Category[];
}

/** 'cancelled' keeps Pro until subscription_expires_at (PRD §3.7.4); read the plan with lib/plan.ts hasProAccess. */
export type SubscriptionStatus = 'free' | 'trial' | 'pro' | 'cancelled';

/** Days as the server stores them in reminder_days. */
export type ReminderDay = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';

/** GET /users/me (API contract §5). Only the fields the web app reads so far. */
export interface Profile {
  id: string;
  email: string;
  display_name?: string | null;
  avatar_url?: string | null;
  subscription_status: SubscriptionStatus;
  subscription_expires_at?: string | null;
  trial_started_at?: string | null;
  streak_count: number;
  items_saved_this_month: number;
  timezone: string;
  notification_permission: 'not_asked' | 'granted' | 'denied';
  /** Whether a phone has registered for pushes (the token never leaves the server) */
  has_push_token: boolean;
  /** UTC, "HH:MM:SS+00" */
  reminder_time: string;
  reminder_days: ReminderDay[];
  morning_digest: boolean;
  /** Older servers leave it out: read as "not opted out" */
  analytics_opt_out?: boolean;
  /** Set while the account waits to be deleted (PRD §3.7.5); it can still be restored */
  account_deleted_at?: string;
  /** When the nightly purge removes it for good */
  purge_after?: string;
}

/** PATCH /notifications/settings (API contract §6). */
export interface ReminderSettingsResponse {
  reminder_time: string;
  reminder_days: ReminderDay[];
  morning_digest: boolean;
}

/** POST /engagement/signal (API contract §7). */
export interface SignalResponse {
  recorded: boolean;
  streak_count?: number;
  /** 'opened' only: true when this was the day's first open, the one that moved the Streak (#23) */
  streak_new_day?: boolean;
}

/** POST /saves/bulk: one change to many Saves (#22, API contract §3). */
export type BulkRequest =
  | { action: 'status'; ids: string[]; status: SaveStatus }
  | { action: 'move'; ids: string[]; category_id: string | null }
  | { action: 'delete'; ids: string[] }
  | { action: 'restore'; ids: string[] };

/** The ids the bulk change was applied to (others weren't the person's, or were already in that state). */
export interface BulkResponse {
  ids: string[];
}

/** POST /auth/signup (API contract §2, #24): the new account and its first session. */
export interface SignupResponse {
  user: { id: string; email: string; display_name: string; created_at: string };
  session: { access_token: string; refresh_token: string; expires_at: number };
}

/** The standard error envelope (API contract §error format). */
export interface ApiErrorBody {
  error: { code: string; message: string; statusCode: number };
}
