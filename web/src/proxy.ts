import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { supabaseAnonKey, supabaseUrl } from './lib/env';
import { safeNextPath } from './lib/safeRedirect';

/** Pages a signed-out visitor may see. Everything else needs a session. */
const PUBLIC_PATHS = ['/sign-in', '/sign-up', '/forgot-password'];
/**
 * Pages for everyone, signed in or not: no session check, no redirect. The
 * reset page must open from an email link whoever is signed in (#18, #19).
 */
const OPEN_PATHS = ['/get-the-app', '/reset-password'];

function matches(paths: string[], pathname: string): boolean {
  return paths.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function isPublic(pathname: string): boolean {
  return matches(PUBLIC_PATHS, pathname);
}

/**
 * Runs before every page: refreshes the Supabase session cookies and sends
 * signed-out visitors to sign-in (keeping where they were headed), and
 * signed-in visitors away from sign-in. Data never flows through here — the
 * browser calls the Express API directly (ADR-0027).
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  if (matches(OPEN_PATHS, request.nextUrl.pathname)) return NextResponse.next({ request });

  let response = NextResponse.next({ request });

  const supabase = createServerClient(supabaseUrl(), supabaseAnonKey(), {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(headers ?? {}).forEach(([key, value]) => response.headers.set(key, value));
      },
    },
  });

  // getUser() asks Supabase to confirm the session, so a forged cookie fails here.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname, search } = request.nextUrl;

  const redirectTo = (url: URL): NextResponse => {
    const redirect = NextResponse.redirect(url);
    // Carry over any refreshed session cookies.
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  };

  if (!user && !isPublic(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = '/sign-in';
    url.search = '';
    if (pathname !== '/') url.searchParams.set('next', `${pathname}${search}`);
    return redirectTo(url);
  }

  if (user && isPublic(pathname)) {
    const next = safeNextPath(request.nextUrl.searchParams.get('next'));
    return redirectTo(new URL(next, request.url));
  }

  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.png|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt)$).*)'],
};
