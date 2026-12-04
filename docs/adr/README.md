# Architecture Decision Records

> One numbered file per decision. Statuses: **Accepted** · **Superseded by NNNN** · **Rejected**.
> Reversing a decision = a new ADR that supersedes the old one; never edit history.
> ADRs 0001–0008 are recorded retroactively (2026-09-18) from decisions made during initial build (≈2026-06); they are canonical from that date. `context.md` §7 is the historical narrative they came from.
>
> Architecture reviews (`docs/ARCHITECTURE_REVIEW_*.md`) must not re-litigate Accepted ADRs unless the friction is real enough to reopen one — say so explicitly in the review.

| ADR | Title | Status | Decided |
|-----|-------|--------|---------|
| [0001](0001-fetch-all-client-side-filtering.md) | Fetch-all + client-side filtering for the Library | Accepted | ~2026-06 |
| [0002](0002-never-clear-saves-before-fetch.md) | Never clear the saves array before a fetch completes | Accepted | ~2026-06 |
| [0003](0003-dynamic-ai-category-prompt.md) | AI category prompt built from the user's live categories | Accepted | ~2026-06 |
| [0004](0004-async-ai-processing-via-bullmq.md) | AI processing is async via BullMQ, never in-request | Accepted | ~2026-06 |
| [0005](0005-platform-detection-before-web-fallback.md) | Explicit platform detection before the generic web fallback | Accepted | ~2026-06 |
| [0006](0006-import-tab-replaces-search-tab.md) | Middle tab is Import; search lives inline in the Library | Accepted | ~2026-06 |
| [0007](0007-auth-tokens-in-securestore-only.md) | Auth tokens live in SecureStore only | Accepted | ~2026-06 |
| [0008](0008-onboarding-gate-separate-from-session.md) | Onboarding completion gates Main separately from the session | Accepted | ~2026-06 |
| [0009](0009-single-owner-offline-queue.md) | offlineQueue.ts is the sole owner of the offline queue | Accepted | 2026-06-09 |
| [0010](0010-single-platform-detection-module.md) | One shared platform-detection module | Accepted | 2026-09-18 |
| [0011](0011-aiservice-owns-categorisation.md) | aiService owns categorisation semantics end-to-end | Accepted | 2026-09-18 |
| [0012](0012-derive-once-saves-store.md) | savesStore derives the visible list through one helper | Accepted | 2026-09-18 |
| [0013](0013-realtime-owned-by-service-module.md) | Realtime subscription owned by services/realtime.ts | Accepted | 2026-09-18 |
| [0014](0014-param-lists-as-type-aliases.md) | Navigation param lists are type aliases, not interfaces | Accepted | 2026-09-18 |
| [0015](0015-manual-test-catalogue-for-now.md) | Manual test catalogue instead of a test framework, for now | Accepted | 2026-09-18 |
| [0016](0016-app-platform-constants-module.md) | App renders platform metadata through constants/platforms | Accepted | 2026-09-18 |
| [0017](0017-authstore-single-session-source.md) | authStore is the single source of session truth | Accepted | 2026-09-18 |
| [0018](0018-paywall-opens-from-api-interceptor.md) | Limit errors open the paywall from the apiClient interceptor | Accepted | 2026-11-23 |
| [0019](0019-free-category-limit-counts-custom-only.md) | The free-tier category limit counts custom categories only | Accepted (confirmed 2026-11-25) | 2026-11-23 |
| [0020](0020-manual-sql-migrations-until-baseline.md) | Schema changes ship as hand-run SQL until a Prisma migrations baseline exists | Accepted | 2026-11-23 |
| [0021](0021-purge-deletes-dependents-explicitly.md) | The soft-delete purge deletes dependent rows explicitly and removes the auth account | Accepted | 2026-11-23 |
| [0022](0022-push-carries-log-id-taps-route-via-linking.md) | Pushes carry their log id; taps route through the linking config | Accepted | 2026-11-24 |
| [0023](0023-upsell-is-trial-day-5-downgrade-banner-is-free.md) | Day-5 upsell targets trial users; the downgrade banner targets the free plan | Accepted (confirmed 2026-11-25) | 2026-11-24 |
| [0024](0024-server-analytics-with-stored-opt-out.md) | Server-side analytics, with the opt-out stored on the user | Accepted | 2026-11-24 |
| [0025](0025-backend-on-render-free-tier-for-testing.md) | The backend runs on Render, on the free plan while testing | Accepted | 2026-11-29 |
| [0026](0026-social-accounts-provisioned-on-first-profile-load.md) | Social sign-in accounts are set up on the first profile load | Accepted | 2026-11-30 |
| [0027](0027-web-app-is-a-separate-nextjs-companion.md) | The web app is a separate Next.js companion, hosted on Vercel | Accepted | 2026-12-01 |
| [0028](0028-pro-sold-on-web-via-revenuecat-web-billing.md) | Pro is sold on the web through RevenueCat Web Billing | Accepted | 2026-12-01 |
| [0029](0029-streak-counts-days-a-save-is-opened-in-either-app.md) | A streak counts days in a row on which a save is opened, in either app | Accepted | 2026-12-01 |
| [0030](0030-web-session-in-supabase-ssr-cookies-with-csp.md) | The web session lives in Supabase's SSR cookies, guarded by a Content Security Policy | Accepted (pending owner confirmation) | 2026-12-02 |
| [0031](0031-web-tracking-waits-for-the-account-choice.md) | Web analytics wait for the account's choice; errors use Sentry's plain browser SDK | Accepted | 2026-12-02 |
| [0032](0032-reminder-times-are-local-times-in-the-account-zone.md) | Reminder times are local wall-clock times in the account's time zone | Accepted | 2026-12-04 |

**Doc version:** 1.1 · **Created:** 2026-09-18 17:34 UTC · **Last updated:** 2026-12-04 (ADR-0032)
