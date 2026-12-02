import { apiBaseUrl } from './env';
import { getSupabase } from './supabase/client';
import type { ApiErrorBody } from './types';

/**
 * The web app's only door to Oshi data: the Express API (ADR-0027). Mirrors
 * the phone's apiClient — attaches the current Supabase access token, does a
 * single silent refresh on 401 (shared by concurrent requests), and signs the
 * person out if the refresh fails.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }

  get isNetworkError(): boolean {
    return this.status === 0;
  }
}

type Query = Record<string, string | number | undefined>;

export interface ApiRequest {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  query?: Query;
  /** Sent as JSON, or as multipart when it's FormData (the profile photo, #18) */
  body?: unknown;
  signal?: AbortSignal;
}

let refreshInFlight: Promise<string | null> | null = null;

async function currentAccessToken(): Promise<string | null> {
  const { data } = await getSupabase().auth.getSession();
  return data.session?.access_token ?? null;
}

/** One refresh for every request that hit a 401 at the same moment. */
function refreshAccessToken(): Promise<string | null> {
  if (!refreshInFlight) {
    refreshInFlight = getSupabase()
      .auth.refreshSession()
      .then(({ data, error }) => (error ? null : (data.session?.access_token ?? null)))
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

async function signOutAndGoToSignIn(): Promise<void> {
  // This browser only: the session here is already dead, and other devices keep theirs.
  await getSupabase().auth.signOut({ scope: 'local' });
  if (typeof window !== 'undefined') {
    const here = `${window.location.pathname}${window.location.search}`;
    const next = here === '/' ? '' : `?next=${encodeURIComponent(here)}`;
    window.location.assign(`/sign-in${next}`);
  }
}

function buildUrl(path: string, query?: Query): string {
  const url = new URL(`${apiBaseUrl()}${path}`);
  Object.entries(query ?? {}).forEach(([key, value]) => {
    if (value !== undefined) url.searchParams.set(key, String(value));
  });
  return url.toString();
}

async function send(path: string, req: ApiRequest, token: string | null): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  const isForm = req.body instanceof FormData;
  // FormData sets its own multipart Content-Type, boundary included.
  if (req.body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;

  try {
    return await fetch(buildUrl(path, req.query), {
      method: req.method ?? 'GET',
      headers,
      ...(req.body !== undefined ? { body: isForm ? (req.body as FormData) : JSON.stringify(req.body) } : {}),
      ...(req.signal ? { signal: req.signal } : {}),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', "Couldn't reach Oshi. Check your connection and try again.");
  }
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const error = (value as { error: unknown }).error;
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error;
}

async function toApiError(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null);
  if (isApiErrorBody(body)) {
    return new ApiError(response.status, body.error.code, body.error.message);
  }
  return new ApiError(response.status, 'UNKNOWN_ERROR', 'Something went wrong. Please try again.');
}

export async function api<T>(path: string, req: ApiRequest = {}): Promise<T> {
  let response = await send(path, req, await currentAccessToken());

  if (response.status === 401) {
    const refreshed = await refreshAccessToken();
    if (!refreshed) {
      await signOutAndGoToSignIn();
      throw new ApiError(401, 'UNAUTHORIZED', 'Your session has ended. Please sign in again.');
    }
    response = await send(path, req, refreshed);
    if (response.status === 401) {
      await signOutAndGoToSignIn();
      throw new ApiError(401, 'UNAUTHORIZED', 'Your session has ended. Please sign in again.');
    }
  }

  if (!response.ok) throw await toApiError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
