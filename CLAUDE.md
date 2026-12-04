# CLAUDE.md

Guidance for AI assistants (Claude Code and others) working in this repository.

## What Oshi is

Oshi is a **smart content inbox**: users share links (Instagram reels, YouTube
videos, TikToks, articles, etc.) into the app, an AI pipeline auto-categorises
and summarises each save, and daily reminder notifications nudge users to
revisit their unread library. Free tier is capped (20 saves/month, 3 custom
categories); **Oshi Pro** unlocks unlimited saves, unlimited categories, faster
AI processing, and per-category reminders.

This repo is a **monorepo with three independently-installed packages**:

| Path       | What it is                          | Stack |
|------------|-------------------------------------|-------|
| `app/`     | Mobile client                       | React Native 0.81 + Expo SDK 54 + TypeScript |
| `backend/` | REST API + async workers + cron     | Node 20 + Express 4 + TypeScript + Prisma |
| `web/`     | Web app (big-screen companion, ADR-0027) | Next.js 16 (App Router) + React 19 + TypeScript |

There is **no root `package.json`** — `app/`, `backend/` and `web/` each have their own
`node_modules` and are installed/run separately. There is no shared code package:
`app/` and `web/` each keep their own client for the same API contract.

## Authoritative documents

These root files are the source of truth. When behaviour is ambiguous, **read
them before guessing** — code comments throughout reference them by section
number (e.g. "PRD §3.2.2", "API contract §3"):

- `PRODUCT_REQUIREMENTS.md` (PRD) — the master spec for all features/business rules.
- `API_CONTRACT.md` — exact request/response shapes for every endpoint. Backend and app must both conform.
- `TECHNICAL_ARCHITECTURE.md` — system layers, data flows, infra, security model.
- `.docx` files (`Oshi_*.docx`) — analytics plan, QA plan, deployment guide, App Store listing. Reference only; not code.

> Note: code occasionally diverges from the older docs (e.g. SDK/library
> versions below). When code and docs disagree on a **version or library**,
> trust the code; when they disagree on **business logic**, trust the PRD and
> flag the discrepancy.

## Commands

### Backend (`cd backend`)
```bash
npm install                # install deps
npm run dev                # tsx watch — hot-reloading dev server on :3000
npm run build              # tsc → dist/
npm start                  # node dist/index.js (production)
npm run lint               # tsc --noEmit  (THIS is the only "lint"/typecheck)
npm run prisma:generate    # regenerate Prisma client after schema.prisma changes
npm run prisma:migrate     # prisma migrate deploy — currently a NO-OP: there is no
                           # migrations baseline. Schema changes ship as hand-run SQL
                           # in prisma/manual-migrations/, applied in Supabase BEFORE
                           # deploying (ADR-0020)
```

### App (`cd app`)
```bash
npm install                # install deps
npm start                  # expo start (Metro)
npm run ios                # expo run:ios   (native build; needs Xcode)
npm run android            # expo run:android
```
EAS build profiles live in `app/eas.json` (`development` / `staging` /
`production`), each injecting a different `EXPO_PUBLIC_API_BASE_URL`.

### Web (`cd web`)
```bash
npm install                # install deps
npm run dev                # next dev on :3001 (3000 is the backend); needs web/.env.local
npm run typecheck          # tsc --noEmit
npm run build              # production build (placeholder NEXT_PUBLIC_* values are fine)
```
Deploys to **Vercel** (project Root Directory `web`, see `docs/DEPLOY_VERCEL.md`).

### Testing & type-checking
- **There is no test framework** wired up (no Jest/Vitest, no `test` script). Do
  not invent test commands. If asked to "run tests", say so and run the
  typecheck instead.
- The de-facto quality gate is **`tsc --noEmit`** in each package. Run it after
  changes:
  - backend: `cd backend && npm run lint`
  - app: `cd app && npx tsc --noEmit`
  - web: `cd web && npm run typecheck && npm run build`
- All three `tsconfig.json` files use `"strict": true` (web also enables
  `noUncheckedIndexedAccess`). The backend additionally
  enables `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` — this is
  why you'll see patterns like `req.params['id'] as string` and conditional
  object spreads instead of assigning `undefined` to optional fields. **Preserve
  these patterns.**

## Backend architecture (`backend/src`)

Bootstrapping order matters and is enforced in `index.ts`:
1. **Sentry is initialised first** (`./services/sentry`) — before any other
   import so it can auto-instrument modules. Keep it the first import.
2. Express app: CORS (allowlist in `index.ts`), `trust proxy`, JSON body limit
   1mb, global rate limiter, routers mounted under `/api/v1`, then the Sentry
   error handler, then `notFoundHandler`, then `globalErrorHandler` **last**.
3. Background workers + cron jobs start in the same process (`startAiWorkers`,
   `startNotificationWorker`, `startDeadLinkChecker`, `startDailyReminderScheduler`,
   `startMonthlySaveCountReset`). Graceful shutdown (`SIGTERM`/`SIGINT`) drains
   them. **The API server and the workers are one deployable** on Render
   (`render.yaml` Blueprint, ADR-0025 — free plan while testing).

### Layout
```
src/
  index.ts            App wiring, CORS, worker/cron startup, graceful shutdown
  health.ts           GET /health (no auth)
  lib/                prisma.ts (singleton client), redis.ts
  middleware/         auth.ts (requireAuth), errorHandler.ts, rateLimiter.ts
  routes/             auth, saves, categories, engagement, users, notifications, subscriptions
  services/           aiService, metadataService, youtubeService, smartSortService,
                      notificationService, purgeService, analytics (posthog-node,
                      respects users.analytics_opt_out — ADR-0024), sentry,
                      userProvisioning (the only code that creates an Oshi
                      account: signup, and GET /users/me for a first Google/
                      Apple sign-in — ADR-0026)
  queue/index.ts      BullMQ queues + enqueue helpers + Redis connection
  workers/            aiProcessor, deadLinkChecker, notificationScheduler
  cron/scheduler.ts   node-cron: daily reminders (every min), monthly counter reset
  prisma/schema.prisma  DB models (snake_case tables, camelCase fields via @map)
```

### Conventions that are non-negotiable in route handlers
- Every handler is `async (req, res, next)` wrapped in `try/catch` → `next(err)`.
  Never let a promise reject unhandled.
- **Validate every request body/query with Zod** before use. See `saves.ts`
  schemas for the pattern.
- Throw `AppError` / use the `Errors.*` factories (`errorHandler.ts`) for
  expected failures. The global handler renders the standard shape:
  `{ error: { code, message, statusCode } }`. 5xx are reported to Sentry; 4xx
  are not.
- All protected routes call `router.use(requireAuth)`. `requireAuth` validates
  the Supabase JWT server-side via the **service-role** Supabase admin client and
  sets `req.userId`. Always scope DB queries by `req.userId`.
- Responses use **snake_case** (per API contract) even though Prisma fields are
  camelCase. Routes have explicit mapping helpers (e.g. `formatSave` in
  `saves.ts`) that also **omit null optional fields** and never return `null` for
  array fields.
- Rate limiting: a global limiter is applied; tighter per-route limiters exist
  (e.g. `savesLimiter` on `POST /saves`).
- Pushes go through `notificationService.sendLoggedPush` only (logs first,
  sends the log id + deep link in the payload).
- **Never AI-process inside a request.** `POST /saves` returns `201` in <300ms
  and enqueues a BullMQ job; the worker does metadata fetch + OpenAI call.

### Async pipeline (the critical path)
`POST /saves` → create row (`processing_status='pending'`) + increment monthly
counter atomically in a `$transaction` → `enqueueAiJob` (Pro users → priority
queue) → **aiProcessor worker**: `fetchContentMetadata` → `classifyContent`
(GPT-4o-mini, temp 0.2, 3 retries w/ backoff, forces "Other" if confidence <0.5)
→ update row to `complete`/`failed` → **Supabase Realtime** pushes the change to
the app (no polling). See `workers/aiProcessor.ts` and `services/aiService.ts`.

Queues (`queue/index.ts`): `ai-processing` (free), `ai-processing-priority`
(Pro), `notification-scheduler` (delayed trial-expiry pushes, scheduled at
signup and on RevenueCat's TRIAL_STARTED by `services/trial.ts`). Redis connection
is derived from `REDIS_URL`.

Cron (`cron/scheduler.ts`, all UTC):
- Daily reminders: runs **every minute**, finds users whose own clock
  (`users.timezone`) reads their `reminder_local_time` and whose
  `reminder_days` includes today there (`isReminderDay`); skips users with
  zero unread saves or who opened Oshi (phone or web, `last_opened_at`) within
  the last 2h. Reminder times are **local times** (ADR-0032,
  `services/reminderTime.ts`, `services/zonedTime.ts`): the apps send UTC with
  today's offset, the server stores the local time it stands for next to it
  and re-derives `reminder_time` for every response, so a reminder keeps its
  local time when the clocks change. NULL local time (account still on the
  `UTC` default zone) = fire at the stored UTC time; the first real zone from
  `PATCH /users/me` ties it.
- Monthly reset: `0 0 1 * *` resets `items_saved_this_month` to 0.
- Per-category reminders (Pro): the same every-minute tick sends a category's
  own reminder at its `reminder_override_local_time` (same rules); Pro users'
  daily reminder then skips categories that have one.
- Morning Digest: every minute, users with Pro (`proAccessWhere`) with `morning_digest` on whose
  local time (`users.timezone`) is 08:00 get a summary of yesterday's saves
  (real local midnight to midnight, `localYesterday`).
- Nightly purge: `0 3 * * *` permanently removes soft-deleted saves (>7 days)
  and users (>30 days).
- Trial end: every minute, accounts whose Trial is over (`endedTrialWhere`)
  move to `free` (`services/trial.ts endFinishedTrials`); Live Sync shows it
  in both apps.

### Data model (`prisma/schema.prisma`)
Tables: `users`, `categories`, `saves`, `user_engagement_signals`,
`notification_logs`. Notes:
- `User.id` is the **Supabase Auth UUID** — not generated by Prisma.
- Enum-like fields are plain strings documented at the top of the schema;
  valid values are enforced by **Supabase CHECK constraints**, not by Prisma.
- Soft deletes: `saves.deleted_at` (purged after 7 days), `users.deleted_at`
  (30 days; the purge also deletes the avatar and the Supabase Auth account).
  The nightly purge is `services/purgeService.ts` (ADR-0021). Always filter
  `deletedAt: null` in queries.
- `DATABASE_URL` must include `?pgbouncer=true` (pooled, runtime). Migrations
  use `DIRECT_URL` (non-pooled) because PgBouncer blocks advisory locks.

## Mobile app architecture (`app/src`)

`App.tsx` is the root. Order: Sentry init → analytics init →
`ShareIntentProvider` → `ThemeProvider` → `AuthInitialiser` (restores session,
syncs JWT to the iOS App Group for the share extension, wires RevenueCat +
PostHog + Sentry user context) → `AppNavigator` → share handlers → offline-queue
banner → milestone celebration overlay. The whole tree is wrapped with the
Sentry error boundary (`wrapWithSentry`).

### Layout
```
src/
  navigation/   AppNavigator.tsx (stacks/tabs + deep-link config), types.ts (param lists)
  screens/      auth/, onboarding/, library/, search/, settings/ + top-level screens
  components/   OshiCard, CategoryTabs, StreakDisplay, UndoToast, *SkeletonCard,
                ReminderSettings (shared by Settings + RemindersScreen),
                CategoryPickerSheet (the only category picker), TimePicker,
                AccountRestorePrompt, etc.
  store/        Zustand: authStore, savesStore, onboardingStore, subscriptionStore
  services/     apiClient (axios), supabase, analytics, errorMonitoring, purchases,
                offlineQueue, shareExtension, realtime, paywall,
                notificationTaps (push tap → deep link + log-open, ADR-0022),
                presence (foreground → last_opened_at + timezone)
  lib/          supabase.ts (re-export for back-compat)
  theme/        index.ts (design tokens), ThemeContext.tsx (light/dark)
  utils/        thumbnailCache.ts, reminderTime.ts (local↔UTC reminder times —
                always use it; never stamp a local time "+00"; the server keeps
                the local time, ADR-0032), categoryRules.ts
                (Category name rules, the web's copy is lib/categoryRules.ts)
share-extension/  ShareExtension.tsx (iOS App Group pending-share handler)
plugins/          withShareExtension.js, withAndroidShareTarget.js (Expo config plugins)
```

### Navigation & deep links
React Navigation **v7**. Root gate in `AppNavigator.tsx`: shows `Main` only when
there is **both** a Supabase session **and** completed onboarding (`onboardingStore`);
right after signing in to an account with no push token it shows `PhoneSetupScreen`
first (share sheet + notifications, `authStore.needsPhoneSetup`, #12).
Deep-link prefix is `oshi://` (e.g. `oshi://library/:categorySlug`,
`oshi://save/:saveId`, `oshi://settings/reminders`). `oshi://notifications/enable`
is intercepted to open OS settings rather than an in-app screen. `navigationRef`
is exported for navigating outside the React tree.

### State (Zustand)
- Zustand for all shared/global state; persisted UI prefs via AsyncStorage.
- `savesStore` is the heart of the Library: it fetches **all** saves once
  (`limit=500`) and does category/search/platform/status filtering **client-side**
  via `applyFilter`. Mutations are **optimistic** (update local state, call API,
  roll back on failure) and re-derive the visible `saves` list each time.
- Realtime (`services/realtime.ts`, channel `library-sync:<userId>`) hears every
  insert/update/delete on the person's `saves` and `categories` and routes it
  into `savesStore.upsertSave` / `removeSave` / `applyCategoryChange` /
  `removeCategory`. `updateSave` is for local partial edits.
- The same channel hears UPDATEs to the person's own `users` row and calls
  `authStore.refreshProfile()` (debounced; it re-reads `GET /users/me`, never
  maps the row), so Account data changed in the web app (plan, Streak, name,
  photo, reminders, Digest, analytics opt-out) shows live (#26). This phone's
  own account edits go through `authStore.applyProfileChanges`, so an older
  read can't undo them. Screens with a form (Profile, ReminderSettings) follow
  the account unless something unsaved is on screen.
- Stores export `useShallow`-wrapped selector hooks (`useSaves`,
  `useSavesActions`, etc.) — prefer these over subscribing to the whole store.

### API client & auth
- `services/apiClient.ts` — axios instance, base URL from
  `EXPO_PUBLIC_API_BASE_URL`. A request interceptor attaches the current
  Supabase JWT; a response interceptor does a **single silent refresh on 401**
  (queuing concurrent requests), and signs out if refresh fails. It also opens
  the paywall on `SAVE_LIMIT_REACHED` / `CATEGORY_LIMIT_REACHED` (via
  `services/paywall.ts openPaywall`, the single entry point for every paywall
  trigger) and still rejects. Background callers of a limited endpoint must pass
  `{ skipPaywall: true }` (the offline-queue flush does). Read error envelopes
  with `getApiError()` / `isLimitError()` rather than `err.message`.
- `services/supabase.ts` is the canonical Supabase client. JWTs are stored in
  **Expo SecureStore only** (key `oshi_session`) via a custom storage adapter —
  never AsyncStorage. The client uses the **anon** key (`EXPO_PUBLIC_*`).

### Theme
`theme/index.ts` holds design tokens (colours, typography, spacing, radius,
shadows) from PRD §7, with a dark-mode override set. Use tokens; don't hardcode
colours/sizes. Light/dark is provided via `ThemeContext`.

## Web app architecture (`web/src`)

A companion to the phone app, not a twin (ADR-0027): Library, reading, adding
links, categories, settings, plan. No share sheet, no reminders delivered, no
offline queue.

- **One server for everything.** All data goes through the Express API
  (`lib/api.ts`, mirrors the phone's `apiClient`: bearer token, one silent
  refresh on 401, sign-out if that fails). Supabase is used directly only for
  sign-in (`lib/supabase/client.ts`) and Realtime. Never add Next.js
  route handlers that read or write Oshi data.
- **Session:** Supabase's cookie session via `@supabase/ssr` (ADR-0030).
  `src/proxy.ts` (Next 16's renamed middleware) refreshes it and redirects
  signed-out visitors to `/sign-in?next=…`; `lib/safeRedirect.ts` guards `next`.
- **Library model** matches the phone: fetch all saves once (`limit=500`),
  filter in memory (ADR-0001), never clear before a fetch completes (ADR-0002).
  State lives in one Zustand store, `lib/libraryStore.ts`, including the
  person's own actions: optimistic, rolling back exactly the changed fields with
  a toast on failure.
- **Reading panel** (`components/SavePanel.tsx`): opens beside the grid; the open
  Save is `?save=<id>` in the address. Opening sends one `opened` signal (from
  `selectSave`, never from a render). Tags show for Pro/Trial only (`hasProFeatures`).
- **Adding links** (`components/AddLinksDialog.tsx`, `lib/addLinks.ts`): one link,
  several, or a bookmarks file, all through `POST /saves` (the server's AI sorts
  them). Batches go one at a time under the rate limit and stop at the first
  Free-plan limit. Free limits are mirrored in `lib/limits.ts`; keep them in step
  with `backend/src/constants/limits.ts`.
- **Finding things** (`components/LibraryToolbar.tsx`, `lib/libraryFilter.ts`):
  search, Status/Platform filters, sort and Grid/List, with the phone's rules
  (search ignores the open Category). Filtering is in memory; a sort change
  re-fetches `GET /saves?sort=`. Sort and view are Device preferences in
  `localStorage`, never sent to the server.
- **Many Saves at once** (#22): a card's tick box (`SaveCard`), Shift-click
  ranges, Ctrl/⌘-click, and `components/SelectionBar.tsx` (Select all, Done,
  Skip, Move to…, Delete). The store's `checkedIds` are separate from the
  panel's `selectedSaveId`, and only ticked Saves **on screen** count (see
  `selectCheckedSaves`). Each bulk action is one `POST /saves/bulk`; the
  toast's Undo (`undo()`, tied to that toast) puts the whole batch back.
  Single deletes use the same undo path (`deleteWithUndo`).
- **Keyboard shortcuts** (`lib/useLibraryShortcuts.ts`, overlay in
  `components/ShortcutsDialog.tsx`): `/`, `j`/`k` (+ arrows from a card), `o`,
  Esc, `d`, `s`, `x`, `z`, `?`. Never while typing, with Ctrl/⌘/Alt, or with a
  dialog or menu open. Add a shortcut to `SHORTCUTS` so the overlay lists it.
- **Streak** (#23, ADR-0029): only the server counts it; the web shows
  `profile.streak_count` (`components/StreakBadge.tsx` in the header, a line in
  Settings) and updates it from each `opened` response. The milestone
  celebration (`components/MilestoneCelebration.tsx`, words in `lib/streak.ts`)
  shows only when the response has `streak_new_day: true` and a milestone
  count, so the phone and the web never both celebrate the same day. The
  account reloads with every Library catch-up, so a lapsed Streak shows.
- **Categories** (`components/CategorySidebar.tsx`, `CategoryMenu.tsx`,
  `CategoryDialogs.tsx`, rules in `lib/categoryRules.ts`): new, edit, reorder,
  delete from the sidebar's ⋯ menu. "Other" keeps its name and can't be
  deleted (the server finds it by name); duplicate names are refused.
- **Settings** (`app/settings/`, actions in `libraryStore`): profile, reminders,
  plan, privacy. Reminder times go through `lib/reminderTime.ts`, the web copy
  of the phone's `utils/reminderTime.ts`: never send a local time as "+00".
  Pro-only controls are locked unless `hasProFeatures`. `lib/presence.ts` sends
  `last_opened_at` + `timezone` (at most every 5 min) from signed-in pages only,
  so web use skips a phone reminder due within 2h. `/get-the-app` (the Settings
  QR code's target) is in `proxy.ts`'s `OPEN_PATHS`: no session needed.
- **Sign-up & onboarding** (#24): `/sign-up` (in `proxy.ts`'s `PUBLIC_PATHS`)
  calls `POST /auth/signup`, hands the session to `auth.setSession`, stores the
  phone's default reminder (7 PM local), then `/welcome`: reminder time, first
  link, get the phone app. Only an account created in this sign-in sees it
  (`lib/onboarding.ts`, a sessionStorage mark with the step); everyone else
  goes to the Library. `components/GetTheApp.tsx` is the one "get the phone
  app" piece: store links, QR code (Settings and onboarding) and the banner on
  browsers narrower than 768px (sign-in, sign-up, and the Library for an
  account without a push token).
- **Password reset & deleting the account** (#19): `/forgot-password` sends
  `POST /auth/reset-password` with `app: 'web'`, so the email links to the web's
  `/reset-password` (also in `OPEN_PATHS`), which takes either link shape
  (`?token=` or Supabase's `#access_token…`, API contract §2). Sign out goes
  through `lib/session.ts`: `signOutOfWeb({ everywhere: false })` ends only this
  browser's session; only account deletion uses `everywhere: true`. Never call
  `supabase.auth.signOut()` bare: its default signs the phone out too. An account
  pending deletion gets `AccountRestorePrompt` on Library and Settings.
- **Live Sync:** `lib/realtime.ts` follows the same rules as the phone's
  `services/realtime.ts` (channel `library-sync:<userId>`, API contract §8).
  It also reloads when the channel rejoins, when the tab becomes visible after
  ≥5s hidden, and when the browser comes back online. Offline, `isOnline` is
  false: a banner shows, and actions must be disabled. There's no offline queue.
  A `users` UPDATE on the person's own row re-reads the profile (debounced
  `loadProfile`, #26); Settings keeps drafts separate from `profile`, so a
  change from the phone shows unless something is typed.
- **Look:** `theme/tokens.css` is the only place colours/type/spacing live (a
  stand-in copied from the phone; a full UI overhaul is planned). Components
  use CSS Modules and only these variables.
- **Usage & errors** (#21, ADR-0031): `src/instrumentation-client.ts` starts
  `lib/monitoring.ts`, which keeps `lib/analytics.ts` (PostHog) and
  `lib/errorReporting.ts` (`@sentry/browser`) following the store's profile.
  Track through the typed helpers on `analytics` (the phone's event names),
  never PostHog directly, and never put emails, names, links or note text in
  an event. Events wait until the profile says analytics are allowed; with
  `analytics_opt_out` PostHog isn't even loaded. Broken pages land on
  `app/error.tsx`, which reports them.
- **Security headers / CSP** in `next.config.ts`: when a ticket adds a service
  (RevenueCat next), add its hosts to `connect-src` there. Sentry and PostHog
  hosts are added only when their env vars are set.
- Types for API responses live in `lib/types.ts`, written from
  `API_CONTRACT.md`; platform badges in `lib/platforms.ts` mirror the phone's.

## API surface (all under `/api/v1`, see `API_CONTRACT.md`)

- **auth**: `POST /auth/signup`, `/signin`, `/reset-password`, + 2 more
- **saves**: `GET /saves`, `GET /saves/check-duplicate` (registered before `/:id`),
  `GET /saves/:id`, `POST /saves`, `PATCH /saves/:id`, `DELETE /saves/:id`,
  `POST /saves/:id/restore` (undo a soft delete), `POST /saves/:id/retry`,
  `POST /saves/bulk` (status / move / delete / restore for up to 500 ids; the
  web's multi-select and its undo)
- **categories**: `GET`, `POST`, `PATCH /:id`, `DELETE /:id` (deletes move saves to "Other")
- **engagement**: `POST /engagement/signal` (feeds the AI smart-sort)
- **users**: `GET /users/me`, `PATCH /users/me`, `POST /users/avatar`, `DELETE /users/me`,
  `POST /users/me/restore` (undo deletion inside the 30-day window)
- **notifications**: register token, log opens, etc.
- **subscriptions**: `POST /subscriptions/webhook` (RevenueCat; validated via
  `REVENUECAT_WEBHOOK_AUTH_HEADER`) + status read

## Key business rules (don't break these)
- Free tier: 20 saves/month (enforced atomically in `POST /saves`), 3 custom
  categories: rows with `is_system_default = false`; the 11 seeded defaults
  never count (ADR-0019). A free user holding more than 3 (after a downgrade)
  can't add saves until back within it (PRD §3.7.4). Limits live in
  `backend/src/constants/limits.ts`. Accounts with Pro bypass all of these.
- **Who has Pro** is one rule: `pro`; `trial` until the Trial ends
  (`subscription_expires_at` for a store trial, else `trial_started_at` + 7
  days); or `cancelled` while `subscription_expires_at` is in the future
  (PRD §3.7.4, §8.1). Server checks go
  through `hasProAccess` / `proAccessWhere` / `proAccessSql`
  (`backend/src/services/planAccess.ts`); the phone (`utils/plan.ts`) and the
  web (`lib/plan.ts`, behind `hasProFeatures`) copy it. Never compare
  `subscription_status` to `'pro'`/`'trial'` directly.
- New signups get **11 default categories** + `trial_started_at = NOW()` and
  their Trial's two notifications (`services/trial.ts`). When the 7 days are
  over, the trial-end cron sets `free` (#29).
- Save status: `unread` → `done` (sets `done_at`) / `skipped` (sets `skipped_at`);
  reverting to `unread` clears both.
- Category names: "Other" can't be renamed or deleted (the server finds it by
  its exact name), and no two of a person's Categories share a name ignoring
  case (the AI matches that way). Enforced by `routes/categories.ts` (409
  `CATEGORY_NAME_TAKEN`) and checked first by the phone (`utils/categoryRules.ts`)
  and the web (`lib/categoryRules.ts`), with the same wording.
- "Smart sort" (`ai_recommended`) is computed in `smartSortService`, cached in
  Redis per (user × category) for 1h, and **invalidated** on new save / status
  change / category move. Other sorts use Prisma cursor pagination directly.
- Streaks are Duolingo-style hard-reset (`streak_count`), counted only by the
  server (`streakService`). An `opened` signal returns `streak_count` and
  `streak_new_day`; the apps celebrate a milestone only when `streak_new_day`
  is true.

## Environment variables

Secrets are **gitignored** (`.env`, `.env.*`). No `.env.example` exists — derive
needed vars from code.

**Backend** (`backend/.env`): `DATABASE_URL` (with `?pgbouncer=true`),
`DIRECT_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `REDIS_URL`,
`OPENAI_API_KEY`, `YOUTUBE_DATA_API_KEY`, `REVENUECAT_WEBHOOK_AUTH_HEADER`,
`SENTRY_DSN`, `PORT`, `APP_ENV`/`NODE_ENV`, `POSTHOG_API_KEY` (optional —
server-side analytics are a no-op without it), `POSTHOG_HOST` (optional) and
`WEB_APP_ORIGINS` (comma-separated web app addresses allowed by CORS, matched
exactly; without it the web app is refused). Optional `WEB_APP_URL`: the web
app's address for password reset emails; without it the first `WEB_APP_ORIGINS`
address is used.

**App** (`app/.env`, must be `EXPO_PUBLIC_*` to reach the client):
`EXPO_PUBLIC_API_BASE_URL`, `EXPO_PUBLIC_SUPABASE_URL`,
`EXPO_PUBLIC_SUPABASE_ANON_KEY`, `EXPO_PUBLIC_REVENUECAT_IOS_KEY`,
`EXPO_PUBLIC_REVENUECAT_ANDROID_KEY`, `EXPO_PUBLIC_SENTRY_DSN`,
`EXPO_PUBLIC_POSTHOG_API_KEY`, `APP_ENV`.

**Web** (`web/.env.local` locally, Vercel env vars in production; template in
`web/.env.example`): `NEXT_PUBLIC_API_BASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_ANON_KEY` — the same values the phone app uses.
Optional: `NEXT_PUBLIC_APP_STORE_URL`, `NEXT_PUBLIC_PLAY_STORE_URL` (the phone
app's store pages; until set, Settings and `/get-the-app` say "coming soon"),
`NEXT_PUBLIC_SENTRY_DSN`, `NEXT_PUBLIC_POSTHOG_API_KEY` and
`NEXT_PUBLIC_POSTHOG_HOST` (EU projects only); each service is off until set.

## External services
Supabase (Postgres + Auth + Storage + Realtime), Redis (BullMQ), OpenAI
GPT-4o-mini, YouTube Data API v3, Expo Push, RevenueCat (payments), PostHog
(analytics), Sentry (errors). Backend deploys to **Render** via `render.yaml` (see `docs/DEPLOY_RENDER.md`;
the older root docs still say Railway); app ships via
**EAS**.

## Coding conventions (from `.cursor/rules/*.mdc` + observed practice)

- **TypeScript strict everywhere. Never `any`** — use `unknown` and narrow.
- Functional components only; guard clauses over nested `if`.
- Descriptive boolean names (`isLoading`, `hasError`, `canSubmit`).
- Handle errors explicitly — no silent failures. (Stores do swallow some network
  errors intentionally to keep the UI responsive; mirror the existing pattern
  rather than adding new silent catches elsewhere.)
- React Native: wrap screens in `SafeAreaProvider`/`SafeAreaView`; never hardcode
  insets/status-bar heights; min touch target **44×44px**; portrait-only; no
  iPad. `FlatList` should set `keyExtractor`, `removeClippedSubviews`, `windowSize`.
- Zustand: use `useShallow` selectors; tokens in SecureStore, not `persist`.
- Supabase: RLS on every table; client uses anon key only; service-role key is
  **server-side only**; prefer Realtime over polling.

### Known drift between the Cursor rules and the actual code
The `.cursor/rules` predate the current code in a few places. **Match the
existing code**, not the rule, when they conflict:
- Rules say "Expo SDK 51 / React Navigation v6". Code uses **Expo SDK 54 / RN
  0.81 / React Navigation v7**.
- Rules mandate "Reanimated 2 for animations" — Reanimated is **not** a
  dependency; animations use `react-native-confetti-cannon` / core APIs.
  (`react-native-draggable-flatlist` was removed 2026-09-18 — zero imports,
  and its required Reanimated peer was never installed.)
- Rules say "use `interface`, never `type`" and "no `console.log`" — the codebase
  uses some `type` aliases and leaves `console.log`/`console.info` in stores,
  workers, and cron (used for diagnostics). Don't add gratuitous logs, but this
  is the established baseline.

## Editor/tooling config (`.cursor/`)
`.cursor/hooks.json` runs Prettier (`--write`) and `tsc --noEmit` after each file
edit **via `cmd.exe`** (Windows-oriented). `.cursor/mcp.json` and
`.cursor/settings.json` configure MCP servers (context7, Supabase, GitHub) and
plugins, with placeholder tokens. These are Cursor-specific and don't affect
Claude Code, but they signal the intended **Prettier + strict-typecheck** loop —
keep edits formatted and type-clean.

## Git workflow
- Repo: `murtazatiz/Oshi`. **`main` is the only branch.** The owner decided
  (2026-12-01) that all work happens directly on `main`: no feature branches,
  no pull requests. This overrides any session default that names a
  `claude/...` branch — commit on `main` and `git push origin main`.
- **A push to `main` deploys straight away, with no review step.** Render
  redeploys the backend when the push changes `backend/` (`render.yaml`,
  `rootDir: backend`); Vercel redeploys the web app when it changes `web/`
  (`web/vercel.json`). So before every push run all three checks
  (`cd backend && npm run lint`, `cd app && npx tsc --noEmit`,
  `cd web && npm run typecheck && npm run build`) and push only when all pass.
- Start each session with `git pull origin main` (another session may have
  pushed), and pull again right before pushing.
- Never create other branches. If one appears, merge anything it holds that
  `main` lacks, then ask the owner to delete it (sessions can't delete
  remote branches).
- Commit with clear messages; only commit/push when asked.

## Agent skills

### Issue tracker
GitHub Issues in `murtazatiz/Oshi`, through `gh api` REST. See `docs/agents/issue-tracker.md`.

### Domain docs
Single context: `GLOSSARY.md` at the root, decisions in `docs/adr/`. Use the
glossary's terms (e.g. "phone app" and "web app", never "mobile client" or
"site") and flag anything that contradicts an ADR.
