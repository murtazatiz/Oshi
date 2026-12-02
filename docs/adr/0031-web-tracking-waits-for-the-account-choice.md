# ADR-0031 — Web analytics wait for the account's choice; errors use Sentry's plain browser SDK

**Status:** Accepted · **Decided:** 2026-12-02 (#21) · **Relates to:** ADR-0024, ADR-0027, ADR-0030

## Context
The web app needs usage events (PostHog) and error reports (Sentry) like the phone. Three things differ from the phone:
- **The analytics choice lives on the account.** The phone keeps a per-device switch, but the web has no device setting. It only learns the choice from `GET /users/me`, after sign-in.
- **The session is in a cookie the page can read** (ADR-0030). Sentry 11 collects cookies, headers and request bodies by default.
- **Some addresses carry personal details**, e.g. `/forgot-password?email=…`. PostHog adds the page address to every event.

## Decision
- **PostHog waits for the account's choice.** Events wait in memory (at most 50) until the profile loads. With analytics on, PostHog's code is downloaded and started, the account is identified by its id (as the phone and the server do), and the waiting events are sent with their original times. With analytics off they're dropped, and PostHog is never downloaded in that browser. Switching off in Settings stops events at once. Signing out resets PostHog.
- **PostHog captures only Oshi's own events**, with the phone's names (`lib/analytics.ts`). It has no autocapture, page views, recordings, surveys, feature flags or extra scripts. Its id is kept in `localStorage`, not a cookie. Addresses lose their query and `#fragment`, and every event carries `source: 'web'`.
- **Errors use `@sentry/browser`, not `@sentry/nextjs`.** The web app does nearly everything in the browser, and the plain SDK needs no build plugin or wrapper around `next.config.ts`. Errors are tagged `app: web`. The only data about the person is the account id. No cookies, headers, bodies or query strings are sent, and click breadcrumbs are off. Errors are reported whatever the analytics choice, as on the phone, because that switch is about usage data.
- Both start in `src/instrumentation-client.ts`, follow the Library store's profile (`lib/monitoring.ts`), and do nothing without their keys.

## Considered Options
- **`@sentry/nextjs`:** it also catches server-side errors (only `proxy.ts` here) and can upload source maps. But it wraps the build and needs an auth token to upload. It can be adopted later if minified stack traces become a problem.
- **PostHog's own opt-out cookie, set before the profile loads:** PostHog would still load and run for people who opted out.
- **Autocapture with masking:** clicked text can include Save titles, so it would need constant care.

## Consequences
Stack traces in Sentry are minified until source maps are uploaded (a later improvement). Events from before the profile loads (sign-in) arrive a moment late, with their original times. A browser that never loads the profile sends nothing, which errs on the side of privacy. Two optional env vars per service, and the CSP's `connect-src` gains their hosts only when set. TC-ANL-03…05.
