# Oshi — Regression Test Cases & Scenarios

> The regression catalogue. **Before merging any feature, run the sections it touches; before any release, run every P0.**
> When you add a feature, add its cases here in the same PR — a feature without cases is untested by definition.
>
> **Doc version:** 1.0 · **Created:** 2026-09-18 17:33 UTC · **Last updated:** 2026-12-02 (usage and error tracking on the web, #21) · **App/Backend:** 1.0.0

## How to run

There is no automated test framework yet (ADR-0015) — these are structured manual cases, split by **Type**:

- **[gate]** — run in a terminal, no environment needed beyond `npm install`.
- **[api]** — run with `curl` against a dev backend (`cd backend && npm run dev`, needs `.env` with Supabase/Redis/OpenAI). Get a JWT by signing in through the app or Supabase dashboard, then:
  `export T="Bearer <jwt>"; export API=http://localhost:3000/api/v1`
- **[app]** — run in the app (Expo dev client / simulator).
- **[e2e]** — app + backend + external service together.
- **[web]** — run in a desktop browser against the web app (`web/`).

**Priorities:** P0 = release-blocking core path · P1 = important, run before feature merges in the area · P2 = edge/rare.

**Recording runs:** copy the section table into the PR description or a dated file `docs/test-runs/RUN_YYYY-MM-DD.md`, mark ✅/❌/⏭, link failures to FIXES_LOG entries.

Status legend for cases themselves: *Active* unless marked **Retired** (IDs are never reused).

---

## 0 · Quality gate

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-GATE-01 | P0 | gate | All packages typecheck; web builds | `cd backend && npm run lint` · `cd app && npx tsc --noEmit` · `cd web && npm run typecheck && npm run build` | All exit 0 with zero errors. This gate was restored on 2026-09-18 (FIX-20260918-03) — treat any new error as a regression, not baseline. The web build needs no real env values (any `NEXT_PUBLIC_*` placeholders work); added 2026-12-02 with the web app (#9). |

## 1 · Auth & onboarding

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-AUTH-01 | P0 | e2e | Signup seeds account | Complete onboarding through account creation with a fresh email | Session created; `GET /users/me` shows `subscription_status: "trial"`, `trial_started_at` set; `GET /categories` returns exactly the 11 **PRD §3.2.1** defaults: Learning, Business, Travel, Food, Fitness, Entertainment, Shopping, Inspiration, Tech, People, Other (seeding previously used non-PRD names — FIX-20260918-15) |
| TC-AUTH-02 | P0 | app | Onboarding gate | Create account (step 5 of 9), kill the app, reopen | App resumes **onboarding**, not the Library — Main requires session AND onboarding-complete (ADR-0008) |
| TC-AUTH-03 | P0 | e2e | Password reset loop | Request reset from Login → open email link `oshi://auth/reset?token=…` → set new password | `POST /auth/reset-password {email}` → 200 (even for unknown email); deep link opens the reset screen; `POST /auth/update-password {token,new_password}` → 200; new password signs in, old doesn't. The phone's request carries no `app`, so the link opens the phone app even once the web app's address is set (#19). **Regression guard for FIX-20260918-11** (this flow used to 422/404 end-to-end) |
| TC-AUTH-08 | P0 | e2e | Account restore within 30 days | Delete the account (Settings), then sign back in, once with email and once with Apple/Google. Choose **Restore**; repeat and choose **Keep it deleted**. Separately, set `deleted_at` to 31 days ago and sign in | A "Welcome back" prompt appears on every sign-in path, showing the purge date. Restore: the app works normally and `deleted_at` is null. Keep deleted: signed out, and the account stays queued. Past the window: `POST /users/me/restore` → 404 (and after the purge the account no longer exists) |
| TC-AUTH-10 | P0 | e2e | Google sign-in | Needs Google set up per `docs/GOOGLE_SIGN_IN_SETUP.md`. (a) Fresh install → onboarding → **Continue with Google** with a Google account that has never used Oshi. (b) Sign out, then Login → **Continue with Google** with the same account. (c) Tap the button, then close the Google page without choosing an account | (a) Google's page opens and closes itself after you pick the account; onboarding carries on to the reminder step; `GET /users/me` returned `just_created: true` once; the account has `subscription_status: "trial"`, your Google name as display name, and the 11 default categories. (b) Straight into the Library, same library, no `just_created`. (c) Back on the same screen, no error, not signed in. **Regression guard for FIX-20261130-01** (the button used to do nothing) |
| TC-AUTH-11 | P0 | e2e | Phone setup for an account that started elsewhere (#12) | (a) Create an account with `POST /auth/signup` (no phone). Fresh install → onboarding → sign in with it. Allow notifications. (b) Sign out and sign in again. (c) Repeat (a) with a new account, but tap Skip on both steps. (d) An account created through phone onboarding: sign out and back in | (a) After sign-in: the share sheet guide, then the notification request, then the Library. `GET /users/me` had `has_push_token: false` before and `true` after allowing. (b) Straight to the Library. (c) Both steps can be skipped, and the Library opens; next sign-in shows them again (still no token). (d) Straight to the Library, as before. Reopening the app with a stored session never shows the steps |
| TC-AUTH-09 | P1 | app | Plan survives token refresh | As a free user, keep the app open past a token refresh (≈1h, or force one) | Settings still says Free, "+ Add Category" still shows (Pro) at the limit, and the Morning Digest switch still opens the paywall. **Regression guard for FIX-20261124-03** (free users used to flip to "trial" after the refresh) |
| TC-AUTH-07 | P1 | api | Signin error code | `POST /auth/signin` with a wrong password | `401` with `code: "INVALID_CREDENTIALS"` per contract §2 (was `UNAUTHORISED` — FIX-20260918-16); message doesn't reveal whether the email exists |
| TC-AUTH-04 | P1 | app | Sign out hygiene | Sign out from Settings | Returned to Auth stack; SecureStore session cleared; iOS App Group JWT cleared (share extension now queues offline instead of posting) |
| TC-AUTH-05 | P0 | app | Session restore + silent refresh | Reopen app with a stored (possibly expired) session | Library loads without a login prompt; on 401 the apiClient refreshes once and retries; if refresh fails, user is signed out cleanly |
| TC-AUTH-06 | P2 | e2e | Account deletion | Settings → delete account → confirm | `DELETE /users/me` soft-deletes (30-day window), user is signed out; sign-in with the deleted account does not restore the library UI |

## 2 · Saving content

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-SAVE-01 | P0 | api | Create save | `curl -X POST $API/saves -H "Authorization: $T" -H 'Content-Type: application/json' -d '{"url":"https://youtube.com/watch?v=abc"}'` | `201` in <300ms; body has `id`, `processing_status:"pending"`, `status:"unread"`, `platform:"youtube"`, `tags:[]`, category = user's "Other"; snake_case keys; no `null`-valued optional keys |
| TC-SAVE-02 | P0 | api | Duplicate URL | POST the same URL twice | Second call → `200` with the existing save + `"duplicate": true`; no new row; monthly counter NOT incremented twice |
| TC-SAVE-03 | P0 | api | Free-tier monthly limit | As a `free` user with `items_saved_this_month = 20`, POST a new URL | Typed error `SAVE_LIMIT_REACHED` (no row created); app shows paywall. As `trial`/`pro`: save succeeds |
| TC-SAVE-04 | P1 | api | Limit increments atomically | POST a save; read `items_saved_this_month` before/after | Exactly +1, and the save row exists — both or neither (single `$transaction`) |
| TC-SAVE-05 | P1 | api | Invalid body | POST `{"url":"not-a-url"}` and `{}` | `VALIDATION_ERROR` envelope `{error:{code,message,statusCode}}`; no row |
| TC-SAVE-06 | P1 | api | Platform detection matrix | POST URLs: `youtu.be/x`, `instagram.com/reel/x`, `tiktok.com/@u/video/1`, `x.com/u/status/1`, `linkedin.com/posts/x`, `fb.watch/x`, `spotify.com/track/x` **and** `open.spotify.com/track/x`, `example.com/article` | `platform` = youtube, instagram, tiktok, twitter, linkedin, facebook, **spotify (both)**, web. Both spotify hosts must agree — the route and worker share one detector (FIX-20260918-02) |
| TC-SAVE-07 | P1 | app | Manual Save URL modal | Open SaveUrl modal, paste a URL, save | Card appears at top instantly (optimistic `addSaveToTop`), category tab badge bumps, then AI fills it in |

## 3 · AI pipeline

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-AI-01 | P0 | e2e | Happy path | Save a rich URL (e.g. a YouTube cooking video); watch the card | pending → processing → complete; category sensible (e.g. Food), summary ≤120 chars, ≤3 tags, thumbnail, `ai_confidence_score` in [0,1]; free p95 ≤30s, pro ≤5s |
| TC-AI-02 | P0 | e2e | Failure & retry | Save an unreachable URL (or run with OpenAI key removed) | Card lands in Failed state, keeping any fetched title/thumbnail. Tap Retry → `POST /saves/:id/retry` → Processing again. Retrying a non-failed save → `422` |
| TC-AI-03 | P1 | api | Low confidence → Other | Feed `parseAiResponse` (exported, `backend/src/services/aiService.ts`) a JSON string with `confidence_score: 0.3, category: "Travel"` and valid names `["Travel","Other"]` | Returned category is `"Other"`. Also: markdown-fenced JSON is stripped; unknown `content_type` → `"other"`; >3 tags truncated; confidence clamped to [0,1] |
| TC-AI-04 | P1 | api | Category deleted mid-processing | `resolveCategoryId("Travel", categories-without-Travel-but-with-Other)` | Returns the "Other" id; with no "Other" either → `null`. Case-insensitive: `"travel"` matches `"Travel"` |
| TC-AI-05 | P0 | e2e | Realtime card update | Two devices (or device + DB console): complete processing for a save | Card updates **without any refresh** via the `library-sync` channel (`app/src/services/realtime.ts`); category tab counts refresh when processing completes or category changes. Cross-device changes: §19 |

## 4 · Library (Home screen)

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-LIB-01 | P0 | app | Fetch-all model | Cold-open the Library with a seeded account; observe network | Exactly one `GET /saves?sort=…&limit=500` (no `category_id` param); tab switches, search, chips cause **zero** further GETs |
| TC-LIB-02 | P0 | app | Category tabs | Switch tabs rapidly | Instant filtering; the list is **never blanked** while data exists (ADR-0002); counts per tab match visible cards |
| TC-LIB-03 | P1 | app | Search fields and scope | On the Food tab, search a term that appears only in: a tag; a creator name; the URL; your personal note on a save; the title of a save in **another** category. Then search `zzz`, then clear the search | Every one matches (case-insensitive, ~300ms after typing stops), including the other-category save; the typed text has a yellow highlight wherever it appears in card titles (light and dark). `zzz` shows `No results for "zzz"` with a try-other-keywords hint, not the empty-library message. Clearing the search returns to Food's saves. **Regression guard for FIX-20261130-02** (notes weren't searched, search was limited to the open tab, no highlight or no-results message) |
| TC-LIB-04 | P1 | app | Chips independence | Select only platform chips → then only status chips → then both | Platform-only filters any status; status-only filters any platform; both = AND. Clear-all resets chips UI and store together |
| TC-LIB-05 | P1 | api | Server search parity | `GET $API/saves?search=foo` | OR-match across title/summary/user_note/creator_name (one shared clause on both sort paths); works combined with `status`/`category_id` |
| TC-LIB-06 | P1 | app | Sorts | Cycle all 5 sorts | recent=newest-first; oldest inverse; shortest ascending with nulls last; manual honours custom order, nulls fall back to recency; selection survives app restart (AsyncStorage) |
| TC-LIB-07 | P1 | app | Filters during slow fetch | Throttle network; trigger refresh; switch category mid-request | When the response lands, the visible list reflects the category selected **now** — no stale-filter mix (FIX-20260918-04) |
| TC-LIB-08 | P2 | app | Pull-to-refresh vs header refresh | Use both | Pull shows the RefreshControl (isRefreshing), header button spins; existing cards remain visible throughout |
| TC-LIB-09 | P0 | app | Facebook save renders | Save an `fb.watch`/`facebook.com` URL; view it in grid, list, and detail | Card and detail render the Facebook badge (📘) — no crash. Unknown/future platform values degrade to the generic Link badge via `getPlatformMeta`. **Regression guard for FIX-20260918-12** |

## 5 · Smart sort & cache

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-SORT-01 | P1 | api | Ranking cache | `GET /saves?sort=ai_recommended` twice within an hour | Second call served from the (user × category) Redis cache — same order, faster |
| TC-SORT-02 | P1 | e2e | Invalidate on new save | Cached order → POST a save → GET again | Order recomputed (cache invalidated for "all" + the save's category) |
| TC-SORT-03 | P1 | e2e | Invalidate on status/category change | Cached order → PATCH a save to done, and separately move one across categories | Recomputed; on category move BOTH old and new category caches invalidate |
| TC-SORT-04 | P0 | e2e | Invalidate on delete | Cached order → DELETE a save → `GET /saves?sort=ai_recommended` immediately | Fresh ranking without the deleted id; `total_count` correct; full pages (no shrunken page from a stale cached order). **Regression guard for FIX-20260918-01** |
| TC-SORT-05 | P1 | e2e | Invalidate after AI classification | Warm the cache while a save is processing → let classification move it from "Other" to its real category → GET again | Fresh ranking reflecting the new category (both "Other" and the destination category caches cleared). **Regression guard for FIX-20260918-14** |

## 6 · Save actions & undo

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-ACT-01 | P0 | e2e | Done / Skip semantics | Mark done; mark another skipped; revert each to unread (via undo or detail) | done sets `done_at` + clears `skipped_at`; skip inverse; revert clears **both**; engagement signals `done`/`skipped` recorded; done also evicts the cached thumbnail |
| TC-ACT-02 | P1 | api | PATCH validation | PATCH someone-else's save id; PATCH with a category_id not owned; PATCH garbage body | 404 (not 403) for both not-mine cases; `VALIDATION_ERROR` for garbage; ownership check is one query that also feeds cache invalidation |
| TC-ACT-03 | P0 | e2e | Delete + undo | Swipe-delete a card; hit Undo within 5s | Card vanishes instantly, undo toast with progress bar; undo calls `POST /saves/:id/restore` → the row's `deleted_at` clears and the card stays back with its pre-delete status/timestamps intact; letting the toast expire leaves the soft-delete in place. **Regression guard for FIX-20260918-13** (undo used to re-vanish the card) |
| TC-ACT-04 | P0 | app | Optimistic rollback | Kill the backend (or airplane-mode after load); mark a card done | Card flips instantly, then **rolls back** when the PATCH fails; no crash, no stuck state |
| TC-ACT-05 | P1 | app | Bulk done/skip/delete | Long-press → select 3+ across categories → each bulk action | All selected update optimistically; multi-select exits; counts refresh; per-item failures don't block the rest (`Promise.allSettled`) |
| TC-ACT-06 | P1 | app | Bulk move category | Multi-select → move to another category | Cards re-badge; they appear under the target tab; counts on both tabs update |
| TC-ACT-07 | P1 | app | Single-save edit category | Kebab → Edit category → pick one | That save moves (PATCH with `category_id`), detail + list reflect it, counts refresh |

## 7 · Categories

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-CAT-01 | P0 | e2e | Free custom-category limit | As a fresh free user (11 seeded defaults), create 3 custom categories in Settings, then a 4th | First three succeed — the 11 defaults don't count. The 4th: Settings' **+ Add Category** reads "(Pro)" and tapping it opens the paywall with the *"You've reached 3 custom categories"* headline (server-side, `POST /categories` → 403 `CATEGORY_LIMIT_REACHED`). Trial/pro unlimited. **Regression guard for FIX-20261123-02** (the old rule counted all categories, so free users could never create one) |
| TC-CAT-02 | P1 | e2e | Rename feeds the AI | Rename "Tech" → "Gadgets", save a tech article | AI prompt uses live names: the save lands in "Gadgets" (dynamic prompt, ADR-0003) |
| TC-CAT-03 | P0 | api | Delete moves saves to Other | Delete a category holding saves | `DELETE /categories/:id` succeeds; its saves now carry the "Other" category; nothing deleted |
| TC-CAT-04 | P2 | api | Counts | `GET /categories` after mixed statuses | Each category's `unread_count`/`total_count` match reality; deleted saves excluded |
| TC-CAT-06 | P1 | app | One category picker everywhere | Open the picker from: a card's kebab → Edit Category; multi-select → Move; Content Detail → Change Category; the share sheet's category badge. With 11 defaults + 3 custom categories | The same sheet each time (titled Change Category / Move to Category), with an emoji on every row. The list **scrolls** and every category is reachable. Follows dark mode. Picking one moves the save and closes the sheet |
| TC-CAT-07 | P1 | app | Settings changes reach the Library immediately | In Settings rename a category, then delete another (with saves); switch to the Library without pulling to refresh | The renamed tab and every card's category chip show the new name. The deleted tab is gone and its saves now show "Other". If the deleted category was the active tab, the Library falls back to All |
| TC-CAT-08 | P1 | e2e | Reorder persists | In Settings move a category up twice and another down once; force-quit and reopen; check `GET /categories` | The order matches what you set, and no two categories share a `sort_order`. **Regression guard for FIX-20261123-09** (only the moved row used to be saved) |
| TC-CAT-09 | P2 | app | Settings shows real counts | Look at Settings → Categories; tap delete on a category with saves | Each row shows "N saves" (not "undefined saves"). The confirmation reads "All N saves in this category will move to Other." |
| TC-CAT-05 | P1 | api | Formatter contract | `PATCH /categories/:id` (rename) on a populated category; inspect any category payload | PATCH response carries **real** unread/total counts (was hardcoded 0/0 — FIX-20260918-19); every category payload includes `slug` (lowercase-hyphenated name); `reminder_override_time` is **omitted** when null, never `null` |

## 8 · Import

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-IMP-01 | P1 | app | Paste URLs | Paste 5 URLs (1 duplicate, 1 junk line) into Import → Paste | Live detection shows 4 valid; sequential POSTs with progress; result = 3 imported, 1 skipped-duplicate; junk ignored |
| TC-IMP-02 | P1 | app | Bookmarks HTML | Pick an exported bookmarks `.html` | File is readable (needs `copyToCacheDirectory` — FIX-20260918-03 №3); links parsed with checkboxes; batch import respects selection |
| TC-IMP-03 | P1 | e2e | Import hits the limit | Free user at 18/20 saves imports 5 URLs | 2 succeed; the 3rd hits 403 → import **stops** (no further POSTs), the paywall opens once (not once per URL), and the result reads "2 saves added, 3 not imported — monthly save limit reached" |

## 9 · Offline queue

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-OFF-01 | P0 | app | Enqueue offline | Airplane mode → share/save 2 URLs | Both queued (`getQueueLength`=2); banner "2 saves queued"; nothing POSTed |
| TC-OFF-02 | P0 | app | Flush on reconnect/foreground | Restore network / background+foreground the app | One flush runs: both URLs POSTed once, queue empties, banner shows synced then idle |
| TC-OFF-03 | P0 | app | No double-flush | Trigger foreground + reconnect near-simultaneously with a seeded queue | Each URL posted **exactly once** (`isProcessing` guard, single owner — ADR-0009 / FIX-20260609-01); server shows no duplicates |
| TC-OFF-04 | P1 | app | iOS App Group drain | Save via share extension while the main app is killed & offline; then open the app online | App-Group pending shares drain into the offline queue, then flush; failed items are re-queued for the next attempt |

## 10 · Notifications & reminders

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-NOTIF-01 | P0 | e2e | Reminder fires on schedule | Set `reminder_time` to 2 minutes from now (UTC-aware), have ≥1 unread, don't open the app | Push arrives that minute, personalised with the biggest unread category |
| TC-NOTIF-02 | P1 | e2e | Skip rules | (a) zero unread; (b) app opened <2h before reminder time | No push in either case |
| TC-NOTIF-03 | P0 | e2e | Notification deep link selects the tab | Tap the reminder push (e.g. `oshi://library/business`) | App opens the Library **with the Business tab selected** (slug matched against category names; `GET /categories` payloads now carry `slug`); open logged via `/notifications/log-open`. **Regression guard for FIX-20260918-17** (the slug used to be dropped) |
| TC-NOTIF-04 | P2 | e2e | Monthly reset | On the 1st (UTC) or by manually running the cron | Every user's `items_saved_this_month` = 0; free users can save again |
| TC-NOTIF-05 | P1 | e2e | Morning Digest delivery | Pro user, digest on, push token set, `timezone` = e.g. `Asia/Kolkata`; save 3 items one day; wait for 08:00 local the next day. Repeat with a user who saved nothing yesterday | First user gets *"Your morning digest ☀️ — Yesterday you saved 3 items — including \"…\""* at 08:00 **local** (02:30 UTC for Kolkata), deep-linking to the Library, and a `notification_logs` row with type `morning_digest`. Second user gets nothing. A user downgraded to free gets nothing. **Requires the 2026-11-23 manual migration** |
| TC-NOTIF-06 | P1 | api | Morning Digest is Pro-only and persists | As Pro: toggle on in Settings → Save Reminders → leave and reopen Settings. As free: `PATCH /notifications/settings {"morning_digest": true}` | Pro: the toggle is still on after reopening, and `GET /users/me` has `morning_digest: true`. Free: the request gets 403 `FORBIDDEN`; in the app the switch opens the paywall instead |
| TC-NOTIF-08 | P1 | e2e | Tapping a push routes and logs the open | Receive a daily reminder with the app (a) killed and (b) backgrounded; tap it. Repeat with a trial-expiry push | The app opens on the reminder's category tab (`oshi://library/<slug>`), or on Subscription for the trial push, both cold and warm. That push's `notification_logs` row is marked opened, and PostHog records `notification_opened` with the type. Relaunching later does **not** replay the old tap |
| TC-NOTIF-09 | P1 | e2e | Per-category reminder (Pro) | As Pro: Settings → edit a category with unread saves → Own reminder time 2 min from now → save. Also set the daily reminder for the same minute. As free: try the switch; via API `PATCH /categories/:id {"reminder_override_time":"19:00:00+00"}` | At that minute, one push about that category plus a daily reminder featuring a **different** category (or none). The row shows ⏰ and the time. Free: the switch opens the paywall and the API returns 403. A downgraded user's leftover override sends nothing |
| TC-NOTIF-10 | P0 | app | Onboarding reminder respects timezone | On a device set to a non-UTC zone (e.g. Asia/Kolkata), pick 7:00 PM in onboarding; check `GET /users/me` and Settings; wait for the reminder. Repeat with Skip | `reminder_time` is the UTC equivalent (13:30:00+00 for Kolkata). Settings shows 7:00 PM, and the push arrives at 7 PM local. Skip stores 7 PM local, not 7 PM UTC. **Regression guard for FIX-20261124-06** |
| TC-NOTIF-07 | P1 | app | Reminders screen | Open `oshi://settings/reminders` | A real "Daily Reminder" screen with a back button (no placeholder), showing the same values as Settings → Daily Reminder; a change saved on either is reflected on the other after reopening |

## 11 · Subscription & paywall

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-SUB-01 | P0 | app | Paywall triggers | As a free user: (a) 21st save via the Save URL modal; (b) 4th custom category in Settings; (c) Settings → Upgrade to Pro; (d) toggle Morning Digest; (e) trial banner → Upgrade Now (as a trial user on expiry day) | Paywall opens every time with the matching headline: (a) "You've used all 20 saves this month" — the Save URL modal also shows the backend's limit message underneath; (b) "You've reached 3 custom categories" — the new-category sheet closes so it can't hide the paywall; (c, d) "Upgrade to Oshi Pro"; (e) "Your Pro trial is ending". PostHog `paywall_viewed` carries the matching `trigger`. **Regression guard for FIX-20261123-01** |
| TC-SUB-05 | P0 | app | Share-sheet limit | As a free user at 20/20, share a link into Oshi from another app | Share card shows *"Monthly save limit reached — upgrade to keep saving"* (not "Queued — will save when back online"); the URL is **not** put in the offline queue; when the card auto-dismisses, the paywall is open beneath it |
| TC-SUB-06 | P1 | app | Background flush never pops the paywall | Free user at 20/20 with saves already in the offline queue → background and foreground the app twice | The queue flush hits 403 silently (`skipPaywall`): **no** paywall appears, the items stay queued, and they go through after an upgrade or the 1st-of-month reset |
| TC-SUB-08 | P1 | app | Day-5 trial upsell banner | A **trial** account ≥ 5 days old opens the Library; tap ✕; reopen the app; then (with a fresh dismissal) tap **See Pro** | *"Enjoying Oshi Pro? Keep it after your trial"* shows. ✕ hides it for 7 days, across restarts. See Pro opens the paywall headed *"Keep Pro after your trial"* (`paywall_viewed` trigger `upsell_banner`). Not shown to accounts < 5 days old, to free or Pro users, or alongside the trial-expiry banner (ADR-0023) |
| TC-SUB-09 | P1 | app | Free-plan (downgrade) banner | A free-plan account (trial ended, or subscription expired) opens the Library; tap ✕; switch tabs and back; force-quit and reopen; tap **Upgrade** | *"You're on the free plan — some features are limited. Upgrade to Pro."* shows. ✕ hides it for the rest of the session (it stays hidden across tab switches) and it returns after relaunch. Upgrade opens the paywall headed *"Get everything back with Pro"*. `downgrade_banner_viewed` fires once per session and `downgrade_banner_dismissed` on ✕. Never shown to trial or Pro users |
| TC-SUB-10 | P1 | e2e | Downgraded user over the category limit can't save | A user with 5 custom categories (created on Pro/trial) drops to free; try to save a URL; delete 2 custom categories; save again | First save: 403 `CATEGORY_LIMIT_REACHED`, the paywall opens, and the message says "…allows 3 custom categories and you have 5…". All existing saves and categories are still visible. After deleting down to 3, the save succeeds. Pro/trial users are never blocked by this (PRD §3.7.4) |
| TC-SUB-07 | P1 | app | Subscription settings screen | Open `oshi://settings/subscription` (or tap a trial-expiry push) as free, trial, pro, and cancelled users | Real screen (no placeholder): shows the current plan; free/trial/cancelled get an upgrade button → paywall; pro/cancelled get **Manage subscription** → the App Store / Play Store subscriptions page; Restore purchases works for all |
| TC-SUB-02 | P0 | api | Webhook auth | POST `/subscriptions/webhook` without / with wrong / with correct `REVENUECAT_WEBHOOK_AUTH_HEADER` | Unauthorized rejected; correct secret updates `subscription_status` per event |
| TC-SUB-03 | P1 | e2e | Upgrade unlocks | Complete a (sandbox) purchase | Status → pro; saves beyond 20 succeed; new AI jobs route to the priority queue (observe faster completion) |
| TC-SUB-04 | P1 | e2e | Downgrade preserves | Expire/cancel to free with >20 saves and >3 categories | Everything remains visible/usable; only **new** saves/categories beyond limits are blocked |

## 12 · Engagement & streaks

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-ENG-01 | P1 | api | Signals recorded | Open, skip, done a save; `POST /engagement/signal` each | Rows in `user_engagement_signals` with correct action + save; smart sort shifts accordingly over time |
| TC-ENG-02 | P1 | api | Server counts the Streak (rewritten 2026-12-02, ADR-0029) | Set `users.timezone` = `Asia/Kolkata`. `POST /engagement/signal {action:"opened"}` twice on one local day; again the next local day; then skip a local day and open again. Separately: open at 23:30 IST and again at 00:30 IST. Fire two `opened` signals at the same moment (two terminals). Then set `streak_last_engaged_date` to three days ago and `GET /users/me` | Responses: 1, 1, 2, then 1 after the skipped day. 23:30 and 00:30 IST count as two days (1 → 2). The simultaneous pair adds 1 once. `GET /users/me` returns `streak_count: 0` for the lapsed streak; the stored column is unchanged until the next open, which returns 1. `done`/`skipped` signals return the current value without changing it |
| TC-ENG-03 | P1 | app | Flame counter and milestones | Phone: with a 2-day Streak from yesterday, open a Save today; open another; quit and reopen the app; look at the Library header and Profile | The Library header flame shows 3 after the first open, and the milestone overlay plays once. The second open and reopening the app don't play it again. Profile's streak row and Streak stat show 3. At 0 the header flame is hidden |
| TC-ENG-04 | P1 | e2e | Time zone kept in step | Fresh sign-in on a phone set to Asia/Kolkata; then change the phone's time zone to Europe/London and relaunch the app | `users.timezone` becomes `Asia/Kolkata`, then `Europe/London` after relaunch. `PATCH /users/me {"timezone":"Mars/Base"}` returns 400 `VALIDATION_ERROR` |

## 13 · Security & API conventions

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-SEC-01 | P0 | api | Auth required | Call any protected endpoint with no/garbage token | 401 envelope; `/health` alone works unauthenticated |
| TC-SEC-02 | P0 | api | User scoping | With user A's token, GET/PATCH/DELETE user B's save id | **404** each time (no existence leak, no 403) |
| TC-SEC-03 | P1 | api | Response conventions | Inspect any save/category payload | snake_case keys; null optionals omitted; `tags` always an array; timestamps ISO-8601 |
| TC-SEC-04 | P1 | api | Rate limiting | Hammer `POST /saves` >60/min | 429 from `savesLimiter`; global limiter guards the rest |
| TC-SEC-05 | P0 | app | Secret hygiene | Grep the app bundle/env usage | Only `EXPO_PUBLIC_*` + anon key on the client; service-role key server-side only; JWT in SecureStore, never AsyncStorage |
| TC-SEC-06 | P0 | api | Web origins (CORS) | Backend with `WEB_APP_ORIGINS=https://oshi-web.vercel.app`: `curl -si -X OPTIONS $API/saves -H 'Origin: https://oshi-web.vercel.app' -H 'Access-Control-Request-Method: GET'`, then the same with `Origin: https://oshi-web.vercel.app.evil.com` and `Origin: https://other.example` | First returns `Access-Control-Allow-Origin: https://oshi-web.vercel.app`; the look-alike and the unknown origin get no allow header (refused). Unset `WEB_APP_ORIGINS` → the web origin is refused too; the phone (no Origin header) is unaffected |

## 14 · Deep links

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-DEEP-01 | P1 | app | Full matrix | Open each: `oshi://library`, `oshi://library/food`, `oshi://save/<id>`, `oshi://settings/reminders`, `oshi://settings/subscription`, `oshi://notifications/enable` | Library home · Food tab · ContentDetail modal · Reminders · Subscription · OS notification settings (intercepted). Unauthenticated → Auth stack first, no crash |

## 15 · Appearance

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-UI-01 | P1 | app | Theme fonts load | Cold-start the app (also once in airplane mode); look at onboarding headlines, screen titles and body text on iOS **and Android** | The splash stays up until fonts are ready. Headlines render in Sora Bold and titles/body in Inter (not the system font). Offline works because the fonts are bundled. On Android, check SemiBold text isn't double-bolded |
| TC-UI-02 | P1 | app | Navigation follows dark mode | Switch Settings → dark mode (and system dark); move between tabs and push/pop screens | The tab bar, stack backgrounds, loading screen and the backdrop during transitions are dark, with no light flashes. Toggling updates them live |

## 16 · Data retention

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-PURGE-01 | P1 | e2e | Save purge | On a staging DB: set one save's `deleted_at` to 8 days ago and another's to 6 days ago (SQL); run the purge (wait for 03:00 UTC or run `purgeDeletedSaves()` via `tsx`) | The 8-day save and its `user_engagement_signals` rows are gone; the 6-day save remains. `POST /saves/:id/restore` on the purged id → 404 |
| TC-PURGE-02 | P0 | e2e | Account purge | On staging: a user with saves, categories, signals, notification logs and an avatar has `deleted_at` 31 days ago; another has 29 days ago; run `purgeDeletedUsers()` | First user: every row is gone, `avatars/<id>/profile.jpg` is removed, and the Supabase Auth user is deleted (sign-in fails). Second user is untouched. A failure for one user is reported to Sentry and doesn't stop the others |

---

## 17 · Analytics

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-ANL-02 | P2 | e2e | Server events and opt-out | With `POSTHOG_API_KEY` set: send a RevenueCat sandbox INITIAL_PURCHASE and CANCELLATION webhook; let a save finish AI processing; receive a reminder push. Then turn Analytics off in Settings and repeat | Before opt-out: `subscription_purchased` (from_trial false), `subscription_cancelled`, `save_ai_processed`, `notification_sent` appear on that user with `source: server` and `environment: SANDBOX`. After opt-out: `users.analytics_opt_out` is true and none of them are sent. Without `POSTHOG_API_KEY` the backend runs normally and sends nothing |
| TC-ANL-01 | P2 | app | Plan events fire | With PostHog's live events view open: sign in, switch a tab, search, change sort and view, swipe, multi-select + bulk action, undo, save a URL (new and duplicate), change a category, add a note, hit the save limit | Each action emits its plan event once (e.g. `library_search_performed` once per settled query, not per keystroke). `save_duplicate_detected` carries `platform` and **no URL**. Nothing fires for a user who opted out in Settings |
| TC-ANL-03 | P1 | e2e | Web events reach PostHog, tagged web, with nothing personal (#21) | Web app with `NEXT_PUBLIC_POSTHOG_API_KEY` set, PostHog's live events view open. Visit `/forgot-password?email=you@…` signed out. Sign in, open a Save, click Open original, add a link (new, then the same again), search "pasta", change sort and view, mark a Save Done, then hit the save limit on a Free account | Nothing at all while signed out. Then, on the account's id (the same person as its phone and server events): `account_signed_in` (method email), `library_viewed`, `save_opened` and `save_link_opened` (the Save's platform), `save_created` (`source_app: web`), `save_duplicate_detected`, one `library_search_performed` (query_length 5, not per key), `library_sort_changed`, `library_view_mode_toggled`, `save_marked_done`, `paywall_viewed` (trigger `save_limit`) and `save_limit_reached` (20). Every event has `source: web`. No email, name, link or note text in any event, and addresses have no query. No PostHog cookie; no requests for PostHog scripts or flags |
| TC-ANL-04 | P1 | e2e | The account's opt-out silences the web (#21) | Signed in on the web: Settings → switch off "Share anonymous usage data"; use the Library, reload. Switch it on again. Then switch it off on the phone, and sign in on the web in a fresh browser | Switching off sends nothing more, before and after the reload. Switching on sends `settings_analytics_opted_in`, and events flow again. The fresh browser makes no request to PostHog, downloads none of its code and stores nothing (no `ph_` keys). Errors still reach Sentry |
| TC-ANL-05 | P1 | e2e | Web errors reach Sentry, tagged web (#21) | Web app with `NEXT_PUBLIC_SENTRY_DSN` set, signed in. In the browser console run `setTimeout(() => { throw new Error('Sentry test from the web app') })`. Then make a page break (on staging, e.g. a Save whose title isn't text) | The error shows in Sentry with tag `app: web`, the environment (`production` or `preview`) and the release (commit), and the user is only the account id. No cookies, headers, request bodies or query strings in it. A broken page shows "Something went wrong" with **Try again** and **Go to your Library**, and is reported with tag `boundary: page` |

## 18 · Web app

Run against the web app (`cd web && npm run dev`, with `web/.env.local` pointing at a dev backend and the same Supabase project as the phone) or the Vercel address. Use an account that already has saves from the phone app.

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-WEB-01 | P0 | web | Signed-out redirect | In a private window open `/`, then `/anything?x=1` | Both land on Sign in; the second keeps `?next=/anything?x=1` and returns there after signing in |
| TC-WEB-02 | P0 | web | Email sign-in | Sign in with a wrong password, then the right one | Wrong: "Email or password is incorrect." Right: the Library shows the same Saves and Categories as the phone app, with the person's photo (or initials) and Settings in the header |
| TC-WEB-03 | P0 | web | Session persistence and sign out | Sign in, close and reopen the browser, open the web app; then Sign out and open `/` | Still signed in after reopening; after Sign out, `/` goes to Sign in |
| TC-WEB-04 | P1 | web | Library states | Have one Save processing (just shared on the phone), one failed, one done, one skipped; also try a Category with no Saves | "Sorting with AI…" on the processing card, "Couldn't process this link" on the failed one, Done/Skipped badges, and the empty-Category message. A thumbnail that fails to load falls back to the platform icon |
| TC-WEB-05 | P1 | web | Category sidebar | Click each Category, then All saves | The grid filters instantly (no network request), the heading follows, counts match the phone |
| TC-WEB-06 | P1 | web | Light/dark follows the OS | Switch the computer between light and dark mode | The web app follows without a reload |
| TC-WEB-07 | P1 | web | Narrow window | Resize to ~700px wide | Sidebar moves above the grid; no horizontal scrolling |
| TC-WEB-08 | P0 | web | Open-redirect guard | Signed in, open `/sign-in?next=https://evil.example` | Stays on the web app's Library |
| TC-WEB-10 | P0 | web | Catch-up after sleep or a dropped connection (#13) | Web app open on the Library. (a) Close the laptop lid (or switch to another tab) for 10 minutes while the phone adds a Save, deletes one and renames a Category. Open it again. (b) Turn Wi-Fi off and on with the web app visible, making a phone change while it's off | (a) Within seconds of the tab being visible again, the web shows all three changes, with no manual reload. (b) Same, within about 30 s of reconnecting |
| TC-WEB-11 | P1 | web | Offline banner (#13) | Turn the computer's network off with the Library open, then back on | "You're offline. Your Library will catch up when you're back online." appears at the bottom without moving the page; it goes when the network returns, and any changes made meanwhile on the phone appear |
| TC-WEB-09 | P1 | web | API unreachable | Stop the backend (or point `NEXT_PUBLIC_API_BASE_URL` at a dead address) and load the Library | "We couldn't load your Library" with Try again; Try again recovers once the backend is back |
| TC-WEB-12 | P0 | web | Reading panel (#14) | Click a Save's card. Note the address. Reload. Press Esc. Repeat on a Free account and on a Trial or Pro account, with a Save that has tags | The panel opens beside the grid with the thumbnail, title, creator, "Saved <date>", reading/watch time, summary, Category, note and **Open original** (opens a new tab). The address ends `?save=<id>`, and a reload reopens it. Esc or × closes it and the address loses `?save`. Tags (`#tag`) show only on Trial and Pro. Each opening records exactly one `opened` engagement signal (one row in `user_engagement_signals`), which counts towards the Streak |
| TC-WEB-13 | P0 | e2e | Panel actions persist and sync (#14) | With the phone app open on the same account: in the web panel mark a Save Done, then Skipped, then Unread; move it to another Category; type a note and wait a second. Reload the web app | Each change shows at once on the web and on the phone within seconds, and is still there after the reload. Category counts in the sidebar follow. Done and Skipped record `done`/`skipped` signals. "Saved" appears next to the note about a second after typing stops (one request, not one per key) |
| TC-WEB-14 | P0 | e2e | Delete and undo (#14) | Delete a Save from the panel, click **Undo** in the message at the bottom. Delete another and let the message go (5 seconds). Check the phone, then reload the web | Delete closes the panel and removes the card at once. Undo puts it back in the same place, exactly as it was (status, Category, note), on both apps. Without undo it stays deleted on both apps and after a reload |
| TC-WEB-15 | P1 | web | Failed action rolls back (#14) | In DevTools → Network, block the request URL pattern `*/saves/*` (or go offline just after clicking). Mark a Save Done, move it, edit its note, delete it | Each change shows, then goes back, with a plain message ("Couldn't update this Save. Please try again." / "…Check your connection and try again."). A note that couldn't be saved stays in the box with "Your text is still here" and **Try again**. While the browser is fully offline, the panel's controls are disabled and say changes are paused |
| TC-WEB-16 | P1 | e2e | Retry a failed Save (#14) | Open a Save showing "Couldn't process this link" (save an unreachable URL from the phone, then fix the cause). Click **Try again** in the panel | `POST /saves/:id/retry` → the panel shows "Sorting with AI…", then a fresh title, summary and Category without a reload; the phone updates too |
| TC-WEB-18 | P0 | e2e | Add one link (#15) | **Add links** → One link: paste a YouTube link, Save. Then type a bare `example.com/some-article`. Create a custom Category (e.g. "Gardening") and add a link that clearly fits it | Each Save is on top of All saves at once with "Sorting with AI…", then gets an AI Category, title and summary without a refresh, within about 30 s on Free and 5 s on Pro/Trial. The bare address is saved as `https://example.com/some-article`. The gardening link goes into the custom Category. The phone shows all three |
| TC-WEB-19 | P0 | e2e | Duplicate link (#15) | Add a link already saved on the phone, exactly as the phone saved it | "That link is already in your Library." with **Open it**, which opens it in the reading panel. No new Save; the monthly count doesn't change |
| TC-WEB-20 | P0 | e2e | Free limits shared with the phone (#15) | Free account: save links on the phone until the count is 18 (`GET /users/me` `items_saved_this_month`). On the web, Several links: paste 5 new links. Then try one more with One link. Separately, a Free account holding 5 custom Categories adds a link | The dialog said "2 of 20 saves left". 2 are saved, then it stops (no more `POST /saves`), and the summary says 3 were not saved because the monthly limit was reached, with when it resets. The single link gets the same message. The 5-Category account is told it has more than 3 custom Categories and to delete some or upgrade |
| TC-WEB-21 | P1 | web | Several links (#15) | Paste 6 lines: 3 new links, one already saved, one line of plain text, and one link to a site that's down. Save. Then paste 60 links on a Pro account and press Stop part-way | Live count "5 links found. 1 line without a link will be skipped." Summary: 3 saved, 1 already in your Library, 1 couldn't be saved (listed, with **Try it again**). The 60-link batch never gets a 429 from the server; if it would, it pauses ("Pausing for a moment…") and carries on. Stop ends it after the link in flight, and the summary says how many weren't saved. Close and Esc don't work mid-batch |
| TC-WEB-22 | P1 | web | Bookmarks file from each browser (#15) | Export bookmarks from Chrome (or Edge), Firefox and Safari. Load each on the Bookmarks file tab (once by Choose a file, once by drag-and-drop). Filter, Select none, tick two, Save | Every http(s) bookmark is listed once with its folder (e.g. "Bookmarks bar / Recipes"); bookmarklets and Firefox's "Recent Tags" style entries are left out; ones already in the Library say "Already saved" and start unticked. Select all/none act on the filtered list only. Only the ticked links are saved. A file that isn't a bookmarks export says so |
| TC-WEB-23 | P0 | web | Search finds things anywhere (#16) | Open the Learning Category. Search a word that's only in a Travel Save's title, then one only in a Save's note, then one only in a summary, a tag and a creator name. Change case. Press Esc; search again and press ×; search again and click a Category | Results come from every Category, whatever is open. The heading reads `Results for "…"` with "N saves in every Category". Matches are highlighted in titles and summaries; a note match shows "Your note: …" with the words highlighted. Case doesn't matter. Esc and × each empty the box (× keeps the cursor there); choosing a Category clears the search and shows that Category |
| TC-WEB-24 | P1 | web | Filters and empty states (#16) | Open Filter. Tick Done, then Unread, then a platform. Untick Unread. Clear filters. Then search a word nothing contains, and open a Category with no Saves | Done and Unread together show either; a platform narrows that further. The Filter button shows how many are ticked. Only platforms in the Library are offered. Filters that match nothing say "No saves match these filters" with **Clear filters**; a search that matches nothing says `No results for "…"` with **Clear search** (or **Clear search and filters**); the empty Category says "Nothing in <name> yet" |
| TC-WEB-25 | P1 | e2e | Sort matches the phone; sort and view stay on this browser (#16) | Same account on phone and web, both on AI Recommended: compare the order. On the web pick each sort, switch to List, reload. Open the web in another browser, and check the phone | The web's smart order matches the phone's. Each sort asks the server for it (`GET /saves?sort=…`) and the cards reorder; Oldest, Shortest (unknown lengths last) and Manual match the phone. After a reload the sort and List view are kept, and the first load already uses them. The other browser and the phone keep their own sort and view |
| TC-WEB-27 | P0 | e2e | Make, rename and delete a Category on the web; the phone follows (#17) | Phone and web open on the same account. On the web: New Category "Woodworking" with 🛠️; save a link about woodworking; rename it "Woodshop" with a typed 🪚; then delete Cooking (which holds Saves) while it's open | The new Category appears at the end of both lists within a few seconds. The link's Save lands in Woodworking once the AI has run. The rename shows on the phone and on every Save card. Deleting asks first ("Its N Saves will move to Other"); then Cooking disappears from both apps, its Saves show Other, Other's count goes up by N, and the web goes back to All saves |
| TC-WEB-28 | P1 | web | Category rules on the web (#17) | New Category: press Create with no name; type "travel" (Travel exists); open "Other"'s menu; edit "Other"; edit any Category and Save without changing anything | "Give it a name." The clash says "You already have a Category called "Travel"." and nothing is sent. Other's menu has no Delete and says "Change emoji"; its name box is read-only and only the emoji is sent. Saving with no change sends no request |
| TC-WEB-29 | P1 | e2e | Free Category limit on the web (#17) | Free account with no custom Categories: make 3. Open New Category again. Then, with 2 custom on the web, make a 3rd on the phone and (before the web shows it) try one more on the web. Switch the account to Pro | The dialog counts down "3 of 3 … 1 of 3 custom Categories left", and the 11 defaults never count. At 3, New Category shows Pro and the dialog explains the limit instead of the form, with nothing sent. The server's refusal shows the same explanation. On Pro there's no note and no limit |
| TC-WEB-30 | P1 | web | Reorder and the options menu (#17) | Point at a Category, open ⋯, Move up; reload. With the keyboard: Tab to a ⋯, Enter, arrows, End, Esc. With the reading panel open, press Esc inside the menu. Make the DELETE fail (offline mid-request) | The count gives way to ⋯ while pointed at or focused. Move up swaps it with the one above (two PATCHes swapping `sort_order`), and the order stays after a reload and on the phone. The first can't move up, the last can't move down. Enter opens the menu on its first item, arrows and Home/End move, Esc closes it back to the button and leaves the panel open. A failed delete puts the Category and its Saves back, with a toast |
| TC-WEB-26 | P2 | web | 500 Saves stay smooth (#16) | An account with 500 Saves; open DevTools → Performance and record. Type a search quickly, tick a filter, and scroll from top to bottom | Typing never stalls (no frame over ~100 ms; results follow within a moment). A filter applies within 300 ms. Scrolling holds 60 fps |
| TC-WEB-31 | P0 | e2e | A reminder set on the web fires on the phone at the same local time (#18) | Phone and computer in the same time zone (e.g. India, UTC+5:30). On the web: Settings → Daily reminder 09:00, days Mon–Fri, Save reminders. Open the phone's Settings → Daily Reminder. Leave one Save unread, don't open Oshi anywhere, and wait for 09:00 on a weekday | The web sends `reminder_time: "03:30:00+00"` and, separately, `reminder_days: ["mon","tue","wed","thu","fri"]` (only what changed). It says "Saved. Daily reminder: 9:00 AM, Weekdays." The phone shows 9:00 AM and Mon–Fri. The push arrives at 09:00 local time |
| TC-WEB-32 | P0 | e2e | Using the web skips a phone reminder due soon (#18) | Set the daily reminder 30 minutes ahead, with Saves unread. Open the web Library (not the phone) and click around; wait past the reminder time. Next day, keep the web closed for 3 hours before it | Loading the web sends `PATCH /users/me` with `last_opened_at` (now) and the browser's `timezone`; moving to Settings, or clicking within 5 minutes, sends no second one. No push arrives that day. With the web (and phone) unused for 2+ hours, the push arrives |
| TC-WEB-33 | P1 | e2e | Name and photo from the web show on the phone (#18) | On the web: Settings → change the name to "Reading Owl" (try an empty name first); Add photo with a large landscape PNG; then choose a text file. Refresh the phone's Profile | An empty name says "Your name can't be empty." and sends nothing. The name is saved trimmed. The photo goes up as one 600×600 JPEG under 600 KB, cut from the middle, and shows round in the web header and in Settings. The text file says "That file isn't an image. Choose a JPEG or PNG photo." The phone shows the new name and photo |
| TC-WEB-34 | P1 | web | Pro-only controls and the plan summary (#18) | Free account with 4 Saves this month (some from the phone): open Settings. Then make it a Trial started 2 days ago and reload: switch on the Morning Digest, give Travel its own time 18:15, Save; switch Travel off, Save | Free: "Free" and the phone's words, "Saves this month 4 of 20" (phone and web together) and custom Categories used. The Morning Digest is locked off with a Pro badge, and Category reminders show locked with no list. Trial: "Pro Trial", "5 days left · ends <date>", no meters. The Digest saves; Travel sends `reminder_override_time` in UTC (12:45 from India) and the phone shows ⏰ 6:15 PM on Travel; switching it off sends `null` |
| TC-WEB-35 | P1 | api | The analytics opt-out from the web is stored on the account (#18) | Settings → switch off "Share anonymous usage data"; `GET /users/me`. Then make the PATCH fail (offline mid-request) and switch it again | `PATCH /users/me { analytics_opt_out: true }`; `GET /users/me` returns `analytics_opt_out: true`, and server-side events for the account stop (ADR-0024). A failed change switches back with "Couldn't save that choice." |
| TC-WEB-36 | P2 | web | Getting the phone app from Settings (#18) | Settings → Reminders with no phone registered, then with one whose notifications are denied. Scan the QR code with an iPhone and with an Android phone, signed out. Repeat once the store addresses are set in Vercel | The card says "Reminders arrive in the Oshi phone app" (no phone), "Notifications are off on your phone" (denied) or "Reminders arrive on your phone". The QR opens `/get-the-app` without asking to sign in: "Coming soon to the App Store and Google Play" until the store addresses are set, then each phone goes straight to its store |
| TC-WEB-37 | P0 | e2e | Forgot password on the web, link opens the web app (#19) | Backend with `WEB_APP_ORIGINS` (or `WEB_APP_URL`) set to the web address. Signed out on the web: type your email, click **Forgot password?**, try `not-an-email`, then your email; open the email on the computer and choose a new password (try `short1`, `nodigitshere` and two different passwords first). Sign in with the old password, then the new one, on the web and on the phone. Repeat with an unknown email | The email comes along to the request page. `not-an-email` is caught before sending. `POST /auth/reset-password {email, app: "web"}` → 200 and "If <email> has an Oshi account, we've sent it a link…" (the same words for the unknown email, which gets no email). The email's link opens `<web>/reset-password` (not the phone app). Too short, no number and a mismatch are each explained and nothing is sent. "Password changed"; the old password fails and the new one works in both apps |
| TC-WEB-38 | P1 | web | Both reset link shapes, used and expired links (#19) | With the Supabase reset template set to `{{ .RedirectTo }}?token={{ .TokenHash }}`: reset, then open the same link a second time. Switch the template back to Supabase's default: reset again, open the link, try your current password, then a new one; open that link once more. Visit `/reset-password` with no link, and while signed in | `?token=` link: changes the password through `POST /auth/update-password`, then "Sign in"; the second time "This link has expired" with **Send a new link**. Default template: the tokens vanish from the address at once; the current password says "That's your current password. Choose a new one."; a new one ends signed in, with **Go to your Library**; reopening says "This link has expired". No link: "This link doesn't work". The page opens whether or not you're signed in |
| TC-WEB-39 | P0 | e2e | Delete the account on the web, restore it from either app (#19) | Signed in on the web and the phone. Web: Settings → **Delete account…**, type `delete`, Cancel; again, type `DELETE`, confirm. Sign in on the web: press Esc, then **Keep it deleted and sign out**. Sign in again → **Restore my account**. Repeat the delete, and restore from the phone instead | The dialog explains the 30 days and stays disabled until `DELETE` is typed in capitals. `DELETE /users/me`, then signed out on the web **and the phone**, with "Your account will be deleted in 30 days…" on the sign-in page. Signing in shows "Welcome back" with the purge date; Esc doesn't close it. Keep deleted signs out of this browser only (the account stays queued). Restore: "Welcome back. Your account is restored.", the Library and Settings work, `account_deleted_at` is gone. Restoring on the phone works the same way |
| TC-WEB-40 | P1 | e2e | Signing out of the web leaves the phone signed in (#19) | Signed in on the web and the phone. Web: Settings → **Sign out** (and, separately, the Library's **Sign out**). Use the phone; then sign in on the web again | The web's logout request carries `scope=local`; the phone stays signed in and keeps working. (Signing out on the phone still signs the web out too: the phone uses Supabase's default, global; tracked separately.) |
| TC-WEB-17 | P1 | web | Panel on narrower windows (#14) | Open a Save at 1280px wide, then resize to ~900px and ~390px. At 900px click the dimmed grid | 1280: the panel sits beside the grid and the grid narrows. 900: it covers the grid with a dimmed backdrop; clicking the backdrop closes it. 390: it fills the width. No horizontal scrolling at any size; light and dark both readable |

## 19 · Sync

Two devices signed in to **the same account**: **A** makes the change, **B** watches its Library. Run each case phone → phone, phone → web (B is the web app, from #13), and, once the web can make changes (#14 onwards), web → phone. Run `backend/prisma/manual-migrations/20261202_realtime_sync.sql` in Supabase first. "Within seconds" means about 5 seconds, with no pull-to-refresh, and without leaving and reopening the screen.

| ID | P | Type | Case | Steps | Expected |
|----|---|------|------|-------|----------|
| TC-SYNC-01 | P0 | e2e | New Save arrives | B on the Library (All). Share a link on A | Within seconds the Save appears at the top of B's Library as "processing", then fills in when the AI finishes (TC-AI-05). B's Category count goes up by one |
| TC-SYNC-02 | P0 | e2e | Delete and undo | Delete a Save on A, then tap Undo on A within the toast's time | It disappears from B within seconds, then comes back on B after Undo. B's counts follow both times |
| TC-SYNC-03 | P0 | e2e | Edits | On A: mark a Save done, mark another skipped, add a note to a third, move a fourth to another Category, then mark the first unread again | Each change shows on B's card within seconds (badge, note on its detail screen once reopened, Category name). B's tab counts follow |
| TC-SYNC-04 | P1 | e2e | Category create, rename, delete | On A: create a Category; rename it and change its emoji; move a Save into it; delete it. Have B's tab on that Category before the delete | B gets the new tab, then the new name and emoji on the tab and on the card. After the delete, B's tab disappears, B goes back to All, and the Save shows under Other |
| TC-SYNC-05 | P1 | e2e | Category order | Reorder Categories on A (Settings → Categories) | B's tabs take the new order within seconds |
| TC-SYNC-06 | P0 | e2e | Other accounts never arrive | Device C signed in to a **second** account, on its Library. Repeat TC-SYNC-01 to 04 on A | Nothing changes on C. Repeat with C making changes: nothing arrives on A or B |
| TC-SYNC-07 | P1 | e2e | Catch-up after a dropped connection | Turn B's network off. On A add a Save and delete another. Turn B's network back on and leave B on the Library | B shows both changes within about 30 seconds of reconnecting, without a manual refresh. Also: background B, make a change on A, bring B back; it shows (foreground refresh) |
| TC-SYNC-08 | P2 | e2e | Nightly purge | Hard-delete a Save row of the account in the Supabase table editor (stands in for the purge) | It disappears from B's Library within seconds |
| TC-SYNC-09 | P1 | api | Realtime publication | In Supabase SQL Editor run the final `SELECT` of `20261202_realtime_sync.sql` | Lists `categories`, `saves` and `users`. Table Editor shows RLS enabled on all three |

## Coverage map

| Area | Cases | Journeys |
|------|-------|----------|
| Gate 0 | TC-GATE-01 | all |
| Auth 1 | 11 | J1, J12, J13 |
| Saves 2 | 7 | J2 |
| AI 3 | 5 | J2, J10 |
| Library 4 | 9 | J5 |
| Smart sort 5 | 5 | J5 |
| Actions 6 | 7 | J5, J6 |
| Categories 7 | 9 | J8 |
| Import 8 | 3 | J7 |
| Offline 9 | 4 | J3 |
| Notifications 10 | 10 | J4 |
| Subscription 11 | 10 | J9 |
| Engagement 12 | 4 | J11 |
| Security 13 | 6 | — |
| Deep links 14 | 1 | J4, J12 |
| Appearance 15 | 2 | all |
| Data retention 16 | 2 | J12 |
| Analytics 17 | 5 | — |
| Web app 18 | 40 | — |
| Sync 19 | 9 | — |

**Total: 149 cases (P0: 57 · P1: 82 · P2: 10 — plus the P0 gate, so 58 P0 rows in all).**

> Paywall wiring landed 2026-11-23 (FIX-20261123-01); TC-SUB-01 is no longer known-blocked.
>
> ⚠ **Dev-data prerequisite for TC-CAT-01:** accounts created before 2026-11-23 had 10 of their 11 defaults stored as `is_system_default = false`, so they still count as custom and stay blocked. Test with a fresh signup, or run the backfill in FIXES_LOG FIX-20261123-02 first.

---

| Doc version | Date (UTC) | Change |
|-------------|------------|--------|
| 1.0 | 2026-09-18 17:33 | Initial catalogue: 64 cases across 15 areas. |
| 1.1 | 2026-09-18 18:30 | +4 regression cases for the wave-2 fixes (AUTH-07, LIB-09, SORT-05, CAT-05); AUTH-01/03, ACT-03, NOTIF-03 sharpened; paywall known-blocked note. |
| 2.5 | 2026-12-02 | ANL-03…05: usage events, the account's opt-out and error reports on the web (#21). |
| 2.4 | 2026-12-02 | WEB-37…40: password reset, account deletion and restore, and sign-out scope on the web (#19); AUTH-03 checks the phone's link still opens the phone app. |
| 2.3 | 2026-12-02 | WEB-31…36: settings on the web and "opened Oshi" from the web (#18); WEB-02's header check updated. |
| 2.2 | 2026-12-02 | WEB-27…30: managing Categories on the web (#17). |
| 2.1 | 2026-12-02 | WEB-23…26: search, filters, sort and view on the web (#16). |
| 2.0 | 2026-12-02 | Web app tickets #9–#15: new §18 Web app (WEB-01…22, including the reading panel WEB-12…17 and adding links WEB-18…22) and §19 Sync, +AUTH-11, ENG-02 rewritten, +ENG-03/04, gate covers the web build. |
| 1.9 | 2026-11-30 13:30 | LIB-03 rewritten for PRD §3.3.8 search: notes, all categories, highlight, no-results. |
| 1.8 | 2026-11-30 10:30 | +AUTH-10 (Google sign-in: first time, returning, cancelled). |
| 1.7 | 2026-11-24 16:47 | Corrected the priority split, which had been mis-tallied since v1.0 (per-section counts were right). The P0 run can now be driven by `scripts/first-deploy-wizard.sh`, which records to `docs/test-runs/`. |
| 1.6 | 2026-11-24 16:23 | SUB-08 rewritten (trial upsell), +SUB-09 (downgrade banner), +SUB-10 (downgraded save block), +ANL-02 (server events + opt-out). |
| 1.5 | 2026-11-24 04:48 | +AUTH-08/09 (account restore, plan survives refresh), +NOTIF-08/09/10 (tap routing, per-category reminders, onboarding timezone), new §17 Analytics (ANL-01). |
| 1.4 | 2026-11-23 07:05 | +CAT-06…09 (shared picker, Settings↔Library sync, reorder persistence, counts), new §15 Appearance (UI-01/02) and §16 Data retention (PURGE-01/02). |
| 1.3 | 2026-11-23 04:23 | +NOTIF-05/06/07 (Morning Digest delivery & persistence, Reminders screen), +SUB-08 (day-5 upsell banner). |
| 1.2 | 2026-11-23 04:11 | Paywall wiring: SUB-01 rewritten per trigger; +SUB-05/06/07; CAT-01 and IMP-03 (now P1) rewritten for the custom-category rule and stop-at-limit import; known-blocked note replaced by a dev-data prerequisite. |
