# ADR-0030 — The web session lives in Supabase's SSR cookies, guarded by a Content Security Policy

**Status:** Accepted, pending owner confirmation · **Decided:** 2026-12-02 (#9) · **Relates to:** ADR-0007, ADR-0027

## Context
In planning, the owner approved keeping the web login in "secure cookies the page's own code can't read" (`httpOnly`), as the web counterpart of ADR-0007 (phone tokens live only in SecureStore). While building #9 that turned out to conflict with another decision. ADR-0027 has the browser call the Express API and Supabase Realtime directly, and both need the access token in the browser. A cookie the page can't read can't supply it.

Supabase's recommended Next.js setup (`@supabase/ssr`) therefore keeps the session in cookies that the page *can* read (`Secure` in production, `SameSite=Lax`). The server-side proxy reads the same cookies to redirect signed-out visitors.

## Decision
- Use `@supabase/ssr`'s standard cookie session. No `localStorage`.
- Guard it with a Content Security Policy (`next.config.ts`):
  - scripts load only from the web app itself
  - data may only be sent to the Oshi API and Supabase (`connect-src`)
  - the page can't be framed
  
  An injected script can't load outside code or send the token anywhere else.
- `src/proxy.ts` confirms the session with Supabase (`getUser`) on every page request, so a forged cookie doesn't get past it.

## Considered Options
- **`httpOnly` cookies plus a Next.js pass-through to the API:** the browser would never hold the token, but every API call would gain an extra hop. Realtime would still need a token in the browser, so the gain is small. It would also add the server layer ADR-0027 avoids.
- **`localStorage`** (supabase-js default): same exposure as readable cookies, and the proxy couldn't see the session.

## Consequences
Any script running on the page can read the session. That's true of every web app that calls APIs from the browser. The CSP is the main defence, so tickets that add a service (Sentry, PostHog, RevenueCat) must add its hosts to `connect-src`/`script-src` deliberately. If the owner wants the stricter option, supersede this ADR with the pass-through design.
