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

/** The standard error envelope (API contract §error format). */
export interface ApiErrorBody {
  error: { code: string; message: string; statusCode: number };
}
