/**
 * Public configuration, read lazily so a build without env vars still
 * succeeds; a missing value fails loudly the first time it is needed.
 * Each `process.env.NEXT_PUBLIC_*` is written out in full because Next.js
 * only inlines literal references into the browser bundle.
 */

function required(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`${name} is not set. Copy web/.env.example to web/.env.local (or set it in Vercel).`);
  }
  return value;
}

export function apiBaseUrl(): string {
  return required('NEXT_PUBLIC_API_BASE_URL', process.env.NEXT_PUBLIC_API_BASE_URL).replace(/\/+$/, '');
}

export function supabaseUrl(): string {
  return required('NEXT_PUBLIC_SUPABASE_URL', process.env.NEXT_PUBLIC_SUPABASE_URL);
}

export function supabaseAnonKey(): string {
  return required('NEXT_PUBLIC_SUPABASE_ANON_KEY', process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

/** An optional https address from the environment, or null when unset or not https. */
function optionalHttpsUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

/** The phone app's App Store page (#18); null until it's listed. */
export function appStoreUrl(): string | null {
  return optionalHttpsUrl(process.env.NEXT_PUBLIC_APP_STORE_URL);
}

/** The phone app's Google Play page (#18); null until it's listed. */
export function playStoreUrl(): string | null {
  return optionalHttpsUrl(process.env.NEXT_PUBLIC_PLAY_STORE_URL);
}
