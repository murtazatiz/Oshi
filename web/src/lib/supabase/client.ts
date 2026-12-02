import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAnonKey, supabaseUrl } from '../env';

/**
 * The browser's Supabase client: sign-in, the session, and (later) Realtime.
 * The session is kept in cookies so the server-side proxy can see who is
 * signed in (ADR-0030). Everything else goes through the Express API
 * (`lib/api.ts`) — never query tables directly from here (ADR-0027).
 */
let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient {
  if (!client) {
    client = createBrowserClient(supabaseUrl(), supabaseAnonKey());
  }
  return client;
}
