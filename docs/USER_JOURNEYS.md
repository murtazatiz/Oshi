# Oshi — User Journeys

> Every end-to-end journey a user can take, as implemented. Each journey lists its trigger, path, outcome,
> and the regression cases in [TEST_CASES.md](TEST_CASES.md) that cover it.
>
> **Doc version:** 1.0 · **Created:** 2026-09-18 17:33 UTC · **Last updated:** 2026-09-18 17:33 UTC

---

## J1 — First run: install → onboarding → first save

**Trigger:** fresh install. **Covers:** TC-AUTH-01/02, TC-NAV-01.

1. App opens to the 9-step onboarding (no session). Steps walk value prop → permissions → account creation (**step 5**: signup seeds 11 default categories + 7-day Pro trial) → preferences (reminder time) → finish.
2. `RootNavigator` shows Main only when session **and** onboarding-complete are both true — quitting after step 5 resumes onboarding, not the Library.
   *Signed up on the web first?* Signing in at step 5 skips the remaining steps, so the phone shows just the share sheet guide and the notification request (`PhoneSetupScreen`, TC-AUTH-11) before the Library.
3. Empty-state Library nudges the user to share their first link or use Import / the Save URL modal.

**Google variant (TC-AUTH-10):** "Continue with Google" opens Google's page in an in-app browser that closes itself; the first profile load sets up the account (11 categories + trial, ADR-0026). A first-time Google user carries on through onboarding; a returning one goes straight to the Library.

**Outcome:** authenticated user, trial active, 11 category tabs, reminder time set.

## J2 — Daily core loop: share from another app

**Trigger:** user is scrolling Instagram/YouTube/Safari and hits Share → Oshi. **Covers:** TC-SAVE-01…07, TC-AI-01/02/05.

```mermaid
flowchart LR
  A[Share sheet → Oshi] --> B[POST /saves <300ms]
  B -->|201| C[Confirmation card, back to origin app]
  B -->|200 duplicate| C2[Already saved notice]
  B -->|SAVE_LIMIT_REACHED| P[Paywall]
  C --> D[Card appears: platform badge + Processing]
  D -->|Realtime UPDATE| E[Card fills: category, summary, tags, thumbnail]
  D -->|AI fails| F[Failed card + Retry button]
```

**Outcome:** the save is in the Library, categorised without the user doing anything. Free users see the limit counter tick toward 20/month.

## J3 — Saving while offline

**Trigger:** J2 or manual save with no connectivity. **Covers:** TC-OFF-01…04.

1. URL is enqueued to the offline queue (`oshi_offline_queue`); iOS share-extension saves go to the App Group queue.
2. Banner shows "X saves queued". On app-foreground or network-reconnect the single flush (guarded, no double-post) drains App Group → offline queue → `POST /saves` each; failures are re-queued.

**Outcome:** nothing is lost; each queued URL becomes a normal J2 save when back online.

## J4 — Morning reminder → revisit

**Trigger:** daily push at the user's `reminder_time`. **Covers:** TC-NOTIF-01…04.

1. Cron matches HH:MM + weekday; skips if zero unread or app opened <2h ago.
2. Notification names the category with most unread; tapping deep-links `oshi://library/:categorySlug` straight to that tab; the open is logged.

**Tapping the push** opens the category tab even when the app was closed, and the open is logged (TC-NOTIF-08). **Variant — own category times (Pro):** a category can have its own reminder time, which sends a separate push for that category; the daily reminder then features the others (TC-NOTIF-09).

**Variant — Morning Digest (Pro):** at 08:00 in the user's timezone, Pro users who opted in get a summary of yesterday's saves, which opens the Library (TC-NOTIF-05). Reminder settings are reachable inline in Settings or directly via `oshi://settings/reminders` (TC-NOTIF-07).

**Outcome:** user lands exactly on the pile they meant to get back to.

## J5 — Triaging the Library

**Trigger:** user browsing. **Covers:** TC-LIB-01…08, TC-ACT-01…07.

- Switch category tabs (instant, client-side) · search (title/creator/summary/note/tags/URL, across all categories, matches highlighted) · platform + status chips (independent) · sort picker (5 modes) · grid/list toggle.
- List view swipes: right = Done, left = Delete. Card kebab: done/skip/edit-category/note/delete. Every action is optimistic with a 5s **Undo** toast; failed API calls roll the card back.
- Open a card → ContentDetail modal → "Open" launches the source app/URL, records an `opened` engagement signal (feeds smart sort), sets `viewed_at`.

**Outcome:** library state matches the server; undo makes triage forgiving.

## J6 — Bulk cleanup

**Trigger:** long-press a card. **Covers:** TC-ACT-05…07.

Multi-select mode → tap to add/remove, "select all in category" → bulk Done / Skip / Delete / Move-to-category → fan-out API calls, counts refresh, multi-select exits.

## J7 — Import an existing hoard

**Trigger:** Import tab (middle tab). **Covers:** TC-IMP-01…03.

- **Paste URLs:** multiline paste → live URL detection → sequential `POST /saves` with progress; duplicates counted as skipped.
- **Browser bookmarks:** pick an exported bookmarks `.html` → parsed `<a href>` list with checkboxes → batch import.

**Outcome:** bulk seeding of the library; every imported URL goes through the same AI pipeline.

## J8 — Managing categories

**Trigger:** category header / edit-category action. **Covers:** TC-CAT-01…04.

Create (free tier: max 3 custom → paywall), rename, re-emoji, delete (**saves move to "Other"**, never lost). AI immediately starts using renamed/created categories (dynamic prompt).

## J9 — Hitting a limit → upgrading

**Trigger:** 21st save in a month, 4th custom category (the 11 defaults don't count), the Settings upgrade row, a Pro-only toggle, the trial-expiry banner, the day-5 upsell banner (trial users, TC-SUB-08), or the free-plan banner (after a downgrade, TC-SUB-09). A downgraded user holding more than 3 custom categories hits the paywall on their next save until they're back within the limit (TC-SUB-10). **Covers:** TC-SUB-01…07, TC-CAT-01, TC-IMP-03.

1. Backend rejects with a typed 403 → `apiClient` opens the Paywall with a trigger-specific headline ("You've used all 20 saves this month"). The surface the user was on reacts too: Save URL shows the limit message, Import stops and reports how many weren't imported, the share sheet says the limit was reached (and doesn't queue).
2. User picks monthly/annual → RevenueCat purchase sheet → on success the paywall closes itself.
3. RevenueCat webhook flips `subscription_status` → limits vanish, AI jobs route to the priority queue, and any over-limit saves waiting in the offline queue sync on the next flush.

Alternative entry: Settings → Subscription (also the target of trial-expiry pushes) shows the current plan, upgrade, Manage subscription, and restore.

**Outcome:** friction exactly at the value moment; content never held hostage — **downgrade preserves everything**, only blocks new saves/categories beyond free limits.

## J10 — Failed AI processing → retry

**Trigger:** card shows the Failed state. **Covers:** TC-AI-02.

Tap Retry → `POST /saves/:id/retry` (only valid from `failed`) → card returns to Processing via Realtime → completes or fails again.

## J11 — Streaks & celebration

**Trigger:** opening a Save, in either app. **Covers:** TC-ENG-02, TC-ENG-03, TC-ENG-04.

Opening a Save sends `POST /engagement/signal {action:"opened"}`; the server counts the day in the person's time zone (ADR-0029) and returns the Streak, which the Library header flame and Profile show. A day without an opened Save resets it (Duolingo-style; reads as 0 straight away). The milestone overlay plays when an open moves the Streak onto 3, 7, 14, 30, 60 or 100.

## J12 — Account lifecycle

**Trigger:** Settings. **Covers:** TC-AUTH-03…06, TC-AUTH-08.

- Profile edit + avatar upload (Supabase Storage signed URL).
- Sign out (clears SecureStore session + App Group JWT).
- Forgot password → email → `oshi://auth/reset?token=…` deep link → new password.
- Delete account → soft delete (30-day window) → signed out.
- Sign back in within 30 days (any method) → "Welcome back" prompt → **Restore my account** (back to normal) or **Keep it deleted and sign out**. After 30 days the nightly purge removes everything (TC-AUTH-08, TC-PURGE-02).

## J13 — Returning user, app cold start

**Trigger:** app open with a stored session. **Covers:** TC-AUTH-05, TC-LIB-01.

Session restored from SecureStore → JWT synced to App Group → RevenueCat/PostHog/Sentry user context wired → Library fetch-all → realtime subscribed → pending share queues drained (J3 tail).

---

### Journey ↔ feature matrix

| Journey | Depends on |
|---------|------------|
| J1 | Auth, onboarding gate, category seeding, trial |
| J2 | Share extension, saves API, AI pipeline, realtime |
| J3 | Offline queue (single-owner), share-extension App Group |
| J4 | Cron reminder engine, push, deep links |
| J5 | savesStore derive-once filtering, optimistic mutations, undo, engagement signals |
| J6 | Multi-select, bulk endpoints fan-out |
| J7 | Import screen, duplicate detection |
| J8 | Categories API, dynamic AI prompt |
| J9 | Limits, paywall, RevenueCat webhook, priority queue |
| J10 | Retry endpoint, realtime |
| J11 | Streak rules, milestone overlay |
| J12 | Supabase auth flows, SecureStore, storage |
| J13 | Session restore, realtime, queue drain |

---

| Doc version | Date (UTC) | Change |
|-------------|------------|--------|
| 1.0 | 2026-09-18 17:33 | Initial journey catalogue (J1–J13). |
| 1.1 | 2026-11-23 04:11 | J9 rewritten for the wired paywall. |
| 1.2 | 2026-11-23 04:23 | J4 Morning Digest variant; J9 upsell-banner trigger. |
| 1.3 | 2026-11-24 04:48 | J4 tap routing + per-category variant; J12 account restore. |
| 1.4 | 2026-11-24 16:23 | J9 banner audiences (ADR-0023) and the downgraded save block. |
| 1.5 | 2026-11-30 10:30 | J1 Google variant (ADR-0026). |
| 1.6 | 2026-11-30 13:30 | J5 search scope per PRD §3.3.8. |
