# Deploying the backend on Render

> How to get the Oshi backend (API + background workers + Redis) running on Render, using the
> Blueprint in `render.yaml` at the repo root. Why Render: [ADR-0025](adr/0025-backend-on-render-free-tier-for-testing.md).
>
> **Doc version:** 1.1 · **Created:** 2026-11-29 14:50 UTC · **Last updated:** 2026-12-02 UTC

The database stays on Supabase; nothing there changes. Render runs two things:

| Render resource | What it is | Plan |
|---|---|---|
| `oshi-backend` | The API the app talks to, plus the AI workers and the reminder/reset/purge cron | Free |
| `oshi-redis` | The job queue (BullMQ) and smart-sort cache | Free |

## One-time setup (≈10 minutes)

1. **Get `render.yaml` onto `main`** — merge the PR that adds it.
2. **Sign up** at [render.com](https://render.com) with **Continue with GitHub**. When GitHub asks which
   repositories Render may see, allow `murtazatiz/Oshi`.
3. In the Render dashboard click **New → Blueprint**, pick the **Oshi** repo, branch **main**. Name the
   blueprint anything (e.g. `oshi`).
4. Render shows the two resources above and asks for the secret values. Open `backend/.env` on your
   computer and copy each one across **exactly** (no quotes, no spaces):

   | Render asks for | Copy from `backend/.env` | Notes |
   |---|---|---|
   | `DATABASE_URL` | `DATABASE_URL` | Port 6543, ends with `?pgbouncer=true` — keep that |
   | `DIRECT_URL` | `DIRECT_URL` | Port 5432 |
   | `SUPABASE_URL` | `SUPABASE_URL` | |
   | `SUPABASE_SERVICE_ROLE_KEY` | `SUPABASE_SERVICE_ROLE_KEY` | Server-only; never put it in the app |
   | `OPENAI_API_KEY` | `OPENAI_API_KEY` | Needed for AI categorisation |
   | `YOUTUBE_DATA_API_KEY` | `YOUTUBE_DATA_API_KEY` | |
   | `REVENUECAT_WEBHOOK_AUTH_HEADER` | `REVENUECAT_WEBHOOK_AUTH_HEADER` | |
   | `SENTRY_DSN` | `SENTRY_DSN` | Optional |
   | `POSTHOG_API_KEY` | `POSTHOG_API_KEY` | Optional |

   Don't add `REDIS_URL`, `PORT`, `NODE_ENV` or `APP_ENV` — the Blueprint sets those itself.
   `GEMINI_API_KEY` and `EXPO_ACCESS_TOKEN` from the file aren't used by the server; skip them.
5. Click **Deploy Blueprint** (Render may call it **Apply**). If Render asks for a payment card to verify
   the account, free-plan resources still aren't charged.
6. Wait for `oshi-backend` to show **Live** (first build ≈5 minutes). Its web address is at the top of
   its page, like `https://oshi-backend-xxxx.onrender.com`.
7. **Check it:** open `https://<that address>/health` in a browser. You should see
   `{"status":"ok", ...}`. (This proves the server runs; signing up in the app proves the database
   connection.)
8. Give that address and the Supabase **anon public** key to whoever builds the app — the app is built
   with `EXPO_PUBLIC_API_BASE_URL=https://<that address>/api/v1`.

After this, every merge to `main` that touches the backend redeploys automatically.

## Database changes: run them in Supabase first

Schema and Supabase setting changes ship as SQL files in `backend/prisma/manual-migrations/`
([ADR-0020](adr/0020-manual-sql-migrations-until-baseline.md)). Each one is safe to run twice. Run each new
file **in date order** in Supabase → SQL Editor, *before* the deploy or app build that needs it (one backfill says to run it *after* the deploy instead):

| File | What it does | Run before |
|---|---|---|
| `20261123_add_morning_digest.sql` | Morning Digest column and notification type | the backend deploy (every `users` query fails without it) |
| `20261124_add_analytics_opt_out.sql` | Server analytics opt-out column | the backend deploy (same reason) |
| `20261202_realtime_sync.sql` | Lets Supabase send live changes for Categories and the account, so the phone and web stay in sync | installing a phone build with live Category sync. Nothing breaks if it's late; Category changes just aren't live |
| `20261204_local_reminder_times.sql` | Columns for reminder times kept as local times, so reminders don't move when the clocks change (ADR-0032) | the backend deploy (every `users` and `categories` query fails without it) |
| `20261204_local_reminder_times_backfill.sql` | Ties existing reminder times to the local time they give today | **after** that backend deploy (not before), and before the next clock change (late March in Europe and North America). Until it runs, existing reminders behave as before |

## Later

- **Pro purchases:** in RevenueCat → Project → Integrations → Webhooks, set the URL to
  `https://<that address>/api/v1/subscriptions/webhook` and the authorization header to the same value
  as `REVENUECAT_WEBHOOK_AUTH_HEADER`.
- **Before real users:** change `oshi-backend` to a paid always-on plan (Starter) and `oshi-redis` to a
  paid plan — see the free-tier limits below. Change the plan in the dashboard or in `render.yaml`.

## Free-tier limits (fine for testing, not for launch)

- **Sleeps after 15 minutes with no requests.** The next request wakes it in about a minute, so the
  first sign-in or save after a quiet spell is slow.
- **Scheduled jobs don't run while it's asleep:** daily reminders, Morning Digest, per-category
  reminders, the nightly purge, and the **monthly save-counter reset (midnight UTC on the 1st)**. A missed
  reset leaves free users stuck at their limit until it next runs.
- **Free Redis can be wiped on restart.** Only jobs still waiting in the queue are lost (e.g. a save
  mid-AI-processing stays "Processing" — use Retry). Saves and accounts live in Supabase and are safe.

---

| Doc version | Date (UTC) | Change |
|-------------|------------|--------|
| 1.0 | 2026-11-29 14:50 | Initial guide for the Render Blueprint. |
| 1.1 | 2026-12-02 | Added the list of database changes to run in Supabase first (#10). |
