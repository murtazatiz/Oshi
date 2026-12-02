import type { NextConfig } from 'next';

/** Origin of a URL env var, or null when it isn't set (e.g. a build without env). */
function originOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

const apiOrigin = originOf(process.env.NEXT_PUBLIC_API_BASE_URL);
const supabaseOrigin = originOf(process.env.NEXT_PUBLIC_SUPABASE_URL);
const supabaseRealtime = supabaseOrigin ? supabaseOrigin.replace(/^http/, 'ws') : null;
const isDev = process.env.NODE_ENV !== 'production';

/**
 * Content Security Policy. The Supabase session lives in cookies the browser
 * code can read (it must, to call the API and Realtime directly — ADR-0030),
 * so the policy limits where scripts may load from and where data may be sent.
 * When a later ticket adds a service (Sentry, PostHog, RevenueCat), add its
 * hosts to connect-src / script-src here.
 */
const csp = [
  "default-src 'self'",
  // Next.js bootstraps with inline scripts; dev mode also needs eval for HMR.
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  // Save thumbnails come from any platform's CDN.
  "img-src 'self' https: data: blob:",
  "font-src 'self'",
  ['connect-src', "'self'", apiOrigin, supabaseOrigin, supabaseRealtime, isDev ? 'ws:' : null]
    .filter((v): v is string => v !== null)
    .join(' '),
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
