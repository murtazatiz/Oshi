# Oshi — Application Behaviour Reference

> Precise runtime semantics: state machines, flows, and business rules as **implemented**.
> Where this document and the PRD disagree on business logic, the PRD wins and the discrepancy should be flagged;
> where it disagrees with older docs on versions/libraries, the code wins (see `CLAUDE.md`).
>
> **Doc version:** 1.0 · **Created:** 2026-09-18 17:32 UTC · **Last updated:** 2026-09-18 17:32 UTC · **App/Backend:** 1.0.0

---

## 1. System shape

Three layers, one backend deployable:

1. **Phone** — React Native 0.81 / Expo SDK 54. Zustand stores, axios `apiClient` (JWT attach + single silent refresh on 401), Supabase JS client (anon key, session in SecureStore under `oshi_session`).
2. **Backend** — Node 20 / Express 4 on Railway. **API server, BullMQ workers, and node-cron jobs run in one process** (`backend/src/index.ts`); Sentry initialises first; graceful shutdown drains workers.
3. **External** — Supabase (Postgres + Auth + Storage + Realtime), Redis (queues + smart-sort cache), OpenAI GPT-4o-mini, YouTube Data API v3, Expo Push, RevenueCat, PostHog (app only), Sentry.

All endpoints live under `/api/v1` and return **snake_case** JSON; optional fields are **omitted when null** (never `null`), array fields are never `null`. Error envelope, always: `{ "error": { "code", "message", "statusCode" } }`. 5xx report to Sentry; 4xx don't.

## 2. The save lifecycle

Two orthogonal state machines on every save, plus a link-health flag:

**`processing_status`** (AI pipeline): `pending → processing → complete | failed`; `failed → pending` via `POST /saves/:id/retry` (only allowed from `failed`, else 422).

**`status`** (user triage): `unread → done | skipped`, both reversible to `unread`.
- `done` sets `done_at = NOW()` and clears `skipped_at`; also emits engagement signal `done` and deletes the cached thumbnail on-device.
- `skipped` sets `skipped_at` and clears `done_at`; emits signal `skipped`.
- reverting to `unread` clears **both** timestamps.

**`link_status`**: `active | unavailable | private`, maintained by the nightly dead-link checker (02:00 UTC).

**Soft deletes:** `DELETE /saves/:id` sets `deleted_at`; the nightly purge (03:00 UTC) removes saves deleted more than 7 days ago. Users: `deleted_at`, and after 30 days the purge removes all their rows, their avatar and their Supabase Auth account (ADR-0021). Every query filters `deleted_at IS NULL`; the one exception is `POST /saves/:id/restore` (added 2026-09-18), which clears `deleted_at` for the undo path — status and timestamps are untouched by delete, so the save returns exactly as it was.

### 2.1 Creating a save (critical path)

```mermaid
sequenceDiagram
  participant X as Share ext / app
  participant A as POST /saves
  participant Q as BullMQ
  participant W as aiProcessor
  participant S as Supabase Realtime
  X->>A: url (+JWT)
  A->>A: free-tier limit check → duplicate check → detectPlatform
  A->>A: $transaction: create row (pending) + increment monthly counter
  A->>Q: enqueue (Pro → priority queue)
  A-->>X: 201 in <300ms (or 200 {duplicate:true})
  Q->>W: job
  W->>W: status→processing → fetch metadata → classifyContent → resolveCategoryId
  W->>W: row → complete (or failed, keeping title/thumbnail if fetched)
  W-->>S: row UPDATE fires postgres_changes
  S-->>X: app merges row via services/realtime.ts → savesStore.upsertSave
```

Rules encoded there:
- **Free tier limit**: 20 saves/calendar month on `items_saved_this_month`. The check and the +1 are **one `UPDATE`** (adds 1 only while the account has Pro, §9 `proAccessWhere`, or is under 20), in the same `$transaction` as the row insert, so saves sent at the same moment (phone + web) can't go past 20 (FIX-20261203-01). Accounts with Pro (Pro, Trial, or a cancelled Pro until it ends, §9) bypass. Limit reached → `SAVE_LIMIT_REACHED` error → app shows paywall.
- **Duplicate URL** (same user, not deleted): returns `200` with the existing save + `duplicate: true` — clients count it as "skipped", never an error.
- **Platform** is detected immediately from the hostname (single module `services/platform.ts`; unparseable → `other`) so the card renders a platform badge before AI finishes; the worker re-detects authoritatively during metadata fetch.
- New saves default to the user's **"Other"** category until AI assigns one.
- **Never AI-process inside a request** — the route only enqueues.

### 2.2 AI classification rules

- Model `gpt-4o-mini`, temperature 0.2, max 200 tokens; 3 attempts with 1s/2s/4s backoff; all-fail → `processing_status='failed'` (metadata that was fetched — title/thumbnail/creator — is still saved).
- System prompt is built **dynamically from the user's actual category names** (defaults only as fallback); "Other" is always present.
- `confidence_score < 0.5` **or** unrecognised category → forced to "Other". Content types outside the fixed set → `other`. Tags capped at 3. Summary capped at 120 chars. Confidence clamped to [0,1].
- Name→id resolution (`resolveCategoryId`) is case-insensitive with "Other"-row fallback; a category deleted mid-processing therefore lands in "Other", or `null` category only if the user somehow lacks "Other". Since 2026-12-03 the server keeps both lookups sound: "Other" can't be renamed or deleted, and no two of a person's Categories can share a name ignoring case (API contract §4, FIX-20261203-05).
- The URL itself is **not** sent to OpenAI — metadata only.

### 2.3 Metadata fetch behaviour

YouTube via Data API v3 (full); Instagram/TikTok/Twitter via Open Graph **only** (scraping beyond OG is forbidden — IP-ban risk); LinkedIn/Facebook use browser-like headers + platform fallback thumbnails; generic web = OG + Cheerio first-500-words. 10s timeout, 5MB response cap.

## 3. Library behaviour (the Home screen)

**Fetch-all, filter-client-side** (ADR-0001): `GET /saves?sort=…&limit=500` with **no** category param, stored as `allSaves`. `GET /saves` fires only on: app load, pull-to-refresh, header refresh, after adding a save, and on sort change. Category tabs, search, platform/status chips are pure in-memory filtering — no API calls.

**The derive-once invariant** (ADR-0012): visible `saves` ≡ `applyFilter(allSaves, activeCategoryId, searchQuery, platformFilter, statusFilter)`, enforced by the single `withDerivedSaves` helper. The saves array is **never cleared before a fetch completes** (ADR-0002) — stale cards + spinner beat a blank screen.

**Search** (PRD §3.3.8) matches title, creator, summary, personal note, tags, and URL (client-side, case-insensitive substring, 300ms debounce). While there is search text the category tab is ignored, so results come from every category; clearing the search returns to the tab. Matches are highlighted in card titles (`searchHighlight` token). When a search or chips match nothing, the Library shows `No results for "…"` (or "No saves match these filters" for chips alone) instead of the empty-library message. **Platform and status chip filters are independent** — each applies only when its selection is non-empty.

**Sorts**: `ai_recommended` (default) | `recent` | `oldest` | `shortest` (nulls last) | `manual` (nulls fall back to recency). Sort preference persists in AsyncStorage (`oshi_sort_global`).

**Categories** live in `savesStore` for every screen. Settings creates, renames, deletes and reorders through it (a reorder swaps the two rows' `sort_order`), so the Library tabs and card chips update immediately. Every category picker is `components/CategoryPickerSheet`. Names follow the web's rules (§3.6), from `utils/categoryRules.ts`: "Other"'s sheet is titled Edit “Other” and its name box is read-only (only the emoji changes, and no `name` is sent); a name another Category already has shows "You already have a Category called “X”." under the box as it's typed, and nothing is sent. Only a changed name is sent. A refusal the phone couldn't foresee (a Category just made on the web) shows the server's message, which uses the same words.

**Category counts** shown on tabs are computed from `allSaves` in memory; `fetchCategories` refreshes server counts after mutations.

### 3.1 Smart sort (`ai_recommended`)

Computed server-side (`smartSortService`) from engagement signals; cached in Redis per **(user × category)** for 1 hour. **Invalidation contract — any mutation of a save's presence, status, or category invalidates**: POST /saves (new save), PATCH (status or category change → both old and new category caches), DELETE and restore (fixed 2026-09-18 — FIX-20260918-01/-13), and the AI worker after classification moves a save out of "Other" (FIX-20260918-14). Other sorts use Prisma cursor pagination directly.

### 3.2 Mutations are optimistic

Every store mutation: update local state (via `withDerivedSaves`) → call API → **roll back local state if the call fails**. Single-item done/skip/delete also arm a 5s **undo toast**; undo restores the previous status via PATCH (an undone delete is a PATCH resurrecting the soft-deleted row's status). Bulk actions (done/skip/delete/move) fan out `Promise.allSettled` PATCH/DELETE calls and exit multi-select immediately.

### 3.3 Web reading panel (#14)

Clicking a card in the web Library opens `web/src/components/SavePanel.tsx` beside the grid (≥1100px wide; narrower, it covers the grid over a dimmed backdrop). The open Save is `libraryStore.selectedSaveId`, mirrored in the address as `?save=<id>` with `history.replaceState`, so a reload or a shared tab reopens it; an unknown id is dropped. `selectSave` sends one `opened` engagement signal per opening (not per render), and the response's `streak_count` updates the stored profile. Tags show only on an account with Pro (§9 `hasProAccess`: Pro, a Trial that hasn't ended, or a cancelled Pro until it ends), the same test the server uses.

Actions are optimistic and live in `libraryStore`: `setStatus` (PATCH, then a `done`/`skipped` signal), `moveToCategory`, `saveNote` (the panel sends it 800 ms after the last keystroke, or at once on blur, close, switching Save or delete), `deleteSave` + `undoDelete` (5 s toast), and `retrySave` (`POST /saves/:id/retry`; Realtime then brings processing → complete). A failure puts back exactly the fields it changed and shows a plain message in the toast; a note that fails keeps its text in the box with **Try again** instead. Undo puts the Save back at its old position at once, waits for the DELETE to finish, then calls `POST /saves/:id/restore`; Realtime's echo of the delete is ignored for that id while the undo is in flight, so the card doesn't flicker. Every successful action re-reads `GET /categories` for counts (a device's own Realtime echo doesn't change anything locally, so it doesn't trigger a count refresh). If the open Save is deleted on another device the panel closes. Offline, the panel's controls are disabled.

### 3.4 Adding links on the web (#15)

**Add links** in the web header opens `web/src/components/AddLinksDialog.tsx` (a native modal `<dialog>`) with three tabs. All three go through `POST /saves` (`libraryStore.addSave`), so the server's queue → worker → OpenAI pipeline sorts and summarises a web link exactly like one shared from the phone, choosing from the person's own Categories (ADR-0003). The new Save goes on top of All saves at once and fills in live.

- **One link**: a bare address gets `https://` added; otherwise the text is sent as typed, because the server spots duplicates by comparing it. A duplicate says "already in your Library" with **Open it**.
- **Several links**: any word starting `http(s)://` or `www.` on any line counts (each link once); other lines are counted as skipped.
- **Bookmarks file**: the "Netscape bookmark" HTML that Chrome, Edge, Firefox and Safari all export, parsed with `DOMParser` (`lib/addLinks.ts parseBookmarksFile`). Only http(s) links, each once, with their folder path; ones already in the Library are marked and start unticked. Filter, Select all/none (of the filtered list), drag-and-drop or Choose a file.

Batches (`saveLinks`) send one link at a time, at least 300 ms apart and at most 50 a minute (the server allows 60), pause 20 s and retry the same link on `RATE_LIMITED` (up to 3 times), and stop at the first Free-plan limit refusal. **Stop** finishes the link in flight. The summary counts saved, already saved, failed (listed, with a retry for just those) and not saved because of a limit or Stop. On the Free plan the dialog shows the saves left this month from `GET /users/me` (phone and web together), updated after each save and re-read after a batch.

### 3.5 Finding things on the web (#16)

The toolbar above the web Library (`web/src/components/LibraryToolbar.tsx`) has search, a Filter button, the sort and a Grid/List switch. The rules are the phone's, in `web/src/lib/libraryFilter.ts`:

- **Search** matches title, creator, summary, note, tags and link, ignoring case, and ignores the open Category (results come from every Category). Choosing a Category clears it, and so do Esc and the × in the box. Matches are highlighted in titles and summaries; a note match shows a short "Your note:" excerpt on the card. The heading reads `Results for "…"` with a count. The list follows the box through `useDeferredValue` rather than a timer, so typing never waits on a 500-card redraw; cards are memoised.
- **Filters**: Status and Platform chips are independent; each applies only when something is chosen. The Platform chips list only platforms the Library contains. The Filter button shows how many are on.
- **Sort** is server-side, like the phone: changing it re-runs `GET /saves?sort=…&limit=500` (only the newest request's answer is used, so two quick changes can't arrive out of order). Smart sort is therefore the same order the phone gets.
- **Sort and view are Device preferences**, kept in this browser's `localStorage` (`oshi.library.sort`, `oshi.library.view`) and read before the first load, so a reload doesn't fetch twice. They never reach the server and don't change the phone or another browser. Blocked storage falls back to AI Recommended and Grid.
- **Empty states**, each worded for its cause: no Saves yet; `No results for "…"` (with **Clear search**, or **Clear search and filters**); "No saves match these filters" (with **Clear filters**); "Nothing in <Category> yet".

### 3.6 Managing Categories on the web (#17)

The web sidebar (`web/src/components/CategorySidebar.tsx`) has **New Category** at the bottom, and a "⋯" button on each Category that takes the count's place while the row is pointed at or focused (always shown on touch screens). Its menu (`CategoryMenu.tsx`, a keyboard-usable menu button) offers **Edit name and emoji**, **Move up**, **Move down** and **Delete…**. The rules are in `web/src/lib/categoryRules.ts`; the dialogs in `CategoryDialogs.tsx`.

- **New and edit** wait for the server (`POST` / `PATCH /categories`), so a failure keeps what was typed in the dialog. Name: up to 40 characters (the phone's limit). Emoji: 32 ready-made choices, or any one typed (a flag or joined emoji counts as one). A new Category goes at the end of the list, and the server's AI offers it for the next Saves straight away (ADR-0003).
- **"Other"** can't be deleted, and its name can't be changed ("Change emoji" only), because the server finds it by name when a Category is deleted and as the AI's fallback. A name another Category already has (ignoring case and surrounding spaces) is refused, because the AI matches names ignoring case. Both rules apply only when a name changes, so an older duplicate never blocks an emoji change. They hold everywhere: the web and the phone check before sending, with the same wording, and the server refuses both (API contract §4: `409 CATEGORY_NAME_TAKEN`, and `422` for renaming "Other"). A refusal the web couldn't foresee (a Category just made on the phone that hasn't arrived) shows the server's message in the dialog.
- **Free plan**: the dialog shows how many of the 3 custom Categories are left (the 11 defaults never count, ADR-0019). With none left, **New Category** shows a Pro badge and the dialog explains the limit instead of the form; this is decided when it opens. If the server still refuses (`CATEGORY_LIMIT_REACHED`, e.g. one made on the phone that hasn't arrived yet), the dialog switches to the same explanation. Pro and Trial have no limit.
- **Delete** asks first ("Delete "X"? Its N Saves will move to Other"), with Cancel focused. Then it's optimistic: the Category goes, its Saves show Other, Other's counts go up, and an open Category goes back to All saves. If the DELETE fails, all of it is put back and a toast says so; a 404 (already deleted elsewhere) counts as done.
- **Move up/down** is optimistic and uses the phone's rule: swap the two `sort_order` values. If they're equal, it renumbers the list instead. On failure the order is put back and re-read from the server.
- Offline, New Category and the ⋯ buttons are disabled. Changes made on the phone arrive live (§4).

### 3.7 Settings on the web (#18)

`/settings` (`web/src/app/settings/`), reached from the avatar and **Settings** link in the Library header. Everything on it is Account data, read and written through the same endpoints as the phone, so changes show in the phone app (after a refresh until account data is live).

- **Profile:** name (`PATCH /users/me { display_name }`, 1–100 characters, trimmed) and photo. The web cuts the photo to a 600×600 square from the middle and sends it as a JPEG under 600 KB (`POST /users/avatar`, multipart field `avatar`). The phone sends a 600px-wide JPEG; both show it in a circle. Without a photo, both apps show initials.
- **Reminders:** a note that reminders arrive as notifications in the phone app, with a QR code and store links. Its wording depends on `has_push_token` and `notification_permission`. The QR code opens `/get-the-app`, a public page that sends a phone to its store once `NEXT_PUBLIC_APP_STORE_URL` / `NEXT_PUBLIC_PLAY_STORE_URL` are set (otherwise "Coming soon"). Time and days follow the phone's rules exactly (`web/src/lib/reminderTime.ts` mirrors `app/src/utils/reminderTime.ts`): the browser's local time becomes UTC `HH:MM:00+00` using today's offset, days are sent as chosen, and at least one day is needed. The server keeps the local time that stands for, so it doesn't move when the clocks change (§8). One **Save reminders** sends only what changed: `PATCH /notifications/settings` for time, days and the Morning Digest, and `PATCH /categories/:id { reminder_override_time }` per Category (`null` clears it). What fails stays as typed, to try again.
- **Pro-only controls** (Morning Digest, Category reminders) show locked with a Pro badge on the Free plan, as on the phone, which reads the Digest as off there. Buying Pro on the web comes later (#20); for now the page points to the phone app.
- **Plan:** the phone's plan names and words. A Trial shows days left (the stored expiry, else `trial_started_at` + 7 days, rounded up); once it's over it shows as the Free plan, even before the server's status says `free` (#29). A cancelled Pro shows "Pro until <date>" and keeps the Pro badge and Pro controls until then; after that it shows as the Free plan (§9). The Free plan shows saves used this month (phone and web together) and custom Categories used.
- **Privacy:** **Share anonymous usage data** sets `analytics_opt_out` on the account (ADR-0024) the moment it's switched, and switches back if that fails. The phone keeps its own per-device switch.
- **"Opened Oshi" from the web** (`web/src/lib/presence.ts`): Library and Settings send `PATCH /users/me { last_opened_at, timezone }` on load, when the tab becomes visible, and on clicks and key presses, at most once every 5 minutes. So recent web use skips a phone reminder due within 2 hours (§8), and the Morning Digest uses the browser's time zone. If the server refuses the zone name, it is dropped and the time still goes.
- Offline: a banner shows and nothing can be saved.
- **Account** (#19): **Sign out** (this browser only, §6) and **Delete account…** (below).

### 3.8 Password reset and account deletion on the web (#19)

- **Forgot password:** the sign-in page links to `/forgot-password`, carrying the typed email. It sends `POST /auth/reset-password { email, app: 'web' }` and always answers "If <email> has an Oshi account, we've sent it a link…", whether or not the account exists. With `app: 'web'` the server points the email's link at the web app's `/reset-password` (`WEB_APP_URL`, else the first `WEB_APP_ORIGINS` address); the phone app sends no `app`, and its link opens the phone app as before.
- **Choosing a new password** (`/reset-password`, open with or without a session): the same rule as signing up (at least 8 characters, with a number), typed twice. The page takes either shape of link (API contract §2): `?token=` goes to `POST /auth/update-password` and then asks the person to sign in; `#access_token=…&type=recovery` signs this browser in and changes the password through Supabase, then offers the Library. The tokens are taken out of the address at once. An expired, used or missing link says so and offers **Send a new link**. The new password works in both apps.
- **Delete account** (Settings → Account): a dialog says what happens (signed out here and on the phone; Saves and Categories kept for 30 days, then deleted; signing in within 30 days in either app restores everything) and needs **DELETE** typed. Then `DELETE /users/me`, sign-out on every device, and the sign-in page shows the 30-day notice.
- **Restore:** signing in to an account pending deletion shows a **Welcome back** prompt over the Library or Settings (the phone shows the same, §6), with the purge date. It can't be dismissed: **Restore my account** (`POST /users/me/restore`, then the Library reloads) or **Keep it deleted and sign out** (this browser only).

### 3.9 Usage and error tracking on the web (#21, ADR-0031)

Started in `web/src/instrumentation-client.ts`; both follow the signed-in account through the Library store's profile (`lib/monitoring.ts`), and both do nothing without their keys.
- **Usage (PostHog, `lib/analytics.ts`):** the phone's event names for what the web does: sign in and out, Library viewed, search (once it settles, with its length and result count), sort, view, Category picked, Save opened, created, duplicate, Done/Skipped/Unread, moved, note, deleted, undo, retry, Open original, the Free limits (`paywall_viewed` with `save_limit` or `category_limit`, `save_limit_reached`), Category and Settings changes, and account deletion and restore. Every event carries `source: 'web'` and the account id, never an email, name, link or note text. Addresses lose their query and fragment. Nothing is captured automatically.
- **The account's choice decides:** events wait in memory until the profile loads (signed-out pages send nothing). With `analytics_opt_out` on, they're dropped and PostHog's code is never downloaded; switching it off in Settings stops events at once, and switching on resumes them. Signing out resets PostHog.
- **Errors (Sentry, `lib/errorReporting.ts`):** uncaught errors and broken pages, tagged `app: web` with the environment and release (the commit). The account id is the only thing about the person: no cookies (the session lives in one), headers, bodies or query strings, and no click breadcrumbs. Reported whatever the analytics choice, as on the phone. A broken page shows "Something went wrong" with **Try again** and **Go to your Library** (`app/error.tsx`; `app/global-error.tsx` if the whole layout fails).

### 3.10 Many Saves at once, and keyboard shortcuts on the web (#22)

- **Ticking Saves:** each card has a tick box in its top-left corner (shown on hover or keyboard focus, on every card once one is ticked, always on touch screens; always shown in List view). Ctrl/⌘-click on a card ticks it without opening it; Shift-click ticks every card between the last one ticked and this one, in screen order. Ticked is separate from the Save open in the panel.
- **What counts:** only ticked Saves **on screen** are acted on. Changing Category, search or filters unticks the ones that left the screen. **Select all N** ticks every Save on screen: the open Category, narrowed by search and filters.
- **The selection bar** (bottom of the screen while anything is ticked): **N selected**, **Select all N**, **Done**, **Skip**, **Move to…**, **Delete**, and × to clear (Esc too). Off while offline.
- **Bulk actions** are one `POST /saves/bulk` each (API contract §3), applied on screen at once (optimistic). Saves already in that status or Category are left out; if none are left, a note says so. Afterwards the ticks clear and a toast offers **Undo** for 5 s: "3 Saves marked done", "2 Saves moved to Travel", "4 Saves deleted". Undo puts every Save back as it was: each to its own earlier status or Category (one request per earlier value), and deleted ones back in their places (`action: 'restore'`, sent after the delete finishes). On failure the Saves go back, an error toast shows, and they're ticked again to retry. Other devices, the phone included, see each change live as ordinary Save updates.
- **Keyboard shortcuts** (`lib/useLibraryShortcuts.ts`; **?** or the **Shortcuts** button lists them): `/` search · `j`/`k` next/previous Save (arrow keys too, from a focused card; in Grid ↑/↓ go to the row above or below) · `o` or Enter open · Esc close the panel, else clear the ticks · `d` Done and `s` Skip (the ticked Saves if any, else the current one; pressing again on a Save already in that status puts it back to Unread, and a toast offers Undo) · `x` tick or untick · `z` Undo. "Current" is the focused card, else the Save open in the panel; with the panel open, `j`/`k` show the next Save in it. Shortcuts never fire while typing (text fields, selects, editable text), with Ctrl, ⌘ or Alt held, while a dialog or menu is open, or for Shift + a letter. The Shortcuts button is hidden on touch screens.
- **Analytics:** `library_multi_select_activated` when the first Save is ticked, `library_bulk_action_performed` with `{ action: done | skip | move | delete, count }` (the phone's names), `undo_action_used` with `delete`, `status` or `move`.

### 3.11 The Streak on the web (#23, ADR-0029)

- **One Streak, counted by the server.** Opening a Save in the web reading panel sends the same `opened` signal as the phone, so a day counts whichever app the person opened a Save in. The web never counts days itself; it shows `profile.streak_count` from `GET /users/me` and from each `opened` response.
- **Where it shows:** a 🔥 + count pill in the Library header (`components/StreakBadge.tsx`; nothing at 0, like the phone; a screen reader hears "Streak: N days in a row with a Save opened"), and a line in Settings → Profile ("🔥 Streak: N days in a row with a Save opened, here or on the phone", or how to start one at 0).
- **Milestones (3, 7, 14, 30, 60, 100):** `components/MilestoneCelebration.tsx` shows the phone's words ("🥉 3-Day Streak!" and so on, `lib/streak.ts`) over the page with confetti (none with reduced motion). It closes with Continue, Esc, a click outside, or by itself after 5 s; Esc closes only the celebration, not the open Save. It shows only when the `opened` response has `streak_new_day: true` and a milestone count (API contract §7), so a milestone celebrated on the phone isn't celebrated again on the web, and a second open the same day never celebrates. Analytics: `streak_milestone_reached { days }`; `streak_reset { previous_streak }` when an open restarts a Streak that was above 1.
- **Staying current:** besides each `opened` response, the account (and so the Streak) reloads when the Library catches up (the channel rejoins, the tab comes back after ≥5 s hidden, the browser comes back online), so a Streak that lapsed overnight or grew on the phone shows without a page reload.
- **Small screens:** below 480 px the Library header is compact (the Add button is just "+", with "Add links" for screen readers) so the flame fits; below 400 px Sign out moves out of the header and stays in Settings → Account.
- **The phone** (same ticket): `subscriptionStore.applyStreakFromSignal(count, isNewDay)` uses `streak_new_day` the same way, and falls back to "the count rose onto a milestone" when the server doesn't send it. Needs a new phone build to reach people.

### 3.12 Signing up and onboarding on the web (#24)

- **Sign-up** (`/sign-up`, linked from sign-in; signed-in visitors are sent on to the Library): name, email, password and "Type it again", with the server's rules checked before sending (name 1–100 characters, a valid email, 8+ characters with a number, both passwords the same). The first field with a problem gets the cursor. `POST /auth/signup` makes the account, with the same 11 Categories and 7-day Trial as a phone sign-up; its session goes into Supabase's cookie session (`auth.setSession`). An email that already has an account (409) says so, with a Sign in link. Then the phone's default reminder is stored (7 PM in the browser's time, every day; the server's own default is 7 PM UTC), and the browser goes to `/welcome`.
- **Who sees onboarding** (`lib/onboarding.ts`): only an account created in this sign-in. Sign-up marks the new account in this tab's sessionStorage, with the step it's on, so a reload carries on at the same step. `/welcome` for any other account (a returning one, another tab, one made on the phone) goes straight to the Library. Signing in never goes to `/welcome`. If the browser blocks storage, `/welcome` shows the steps to whoever sign-up sent there, but can't resume them.
- **The steps** (`app/welcome/WelcomeView.tsx`), each with its own skip, and **Skip to my Library** at the top:
  1. **Set your daily reminder:** a time (7 PM to start) and days (every day), stored in UTC from the browser's time zone like Settings (`lib/reminderTime.ts`). A failed save says so and stays on the step.
  2. **Save your first link:** one pasted link through the Library's add flow (`POST /saves`, `source_app: web`). The Save shows "Sorting with AI…", then, live over Realtime, "Sorted into <Category>" and its summary. A link the AI couldn't read says it's in the Library to retry. Continue doesn't wait for the AI.
  3. **Get the Oshi phone app:** the email to sign in with, the QR code (not on phone-sized screens) and the store links, or "Coming soon" until `NEXT_PUBLIC_APP_STORE_URL` / `NEXT_PUBLIC_PLAY_STORE_URL` are set. **Go to my Library** finishes.
  The page also sends "opened Oshi" and the browser's time zone (`lib/presence.ts`), so the account's `timezone` is right from the start.
- **The phone app banner** (`components/GetTheApp.tsx`, which also holds the store links and QR code that Settings uses): on browsers narrower than 768 px only, "Oshi works best in the phone app" with **Get the app** (`/get-the-app`, which sends a phone to its store once the app is listed) and ×. It shows at the top of sign-in and sign-up, and under the Library header for an account with no phone set up for notifications (`has_push_token` false). The page works as usual underneath. × hides it in that browser for good (`localStorage`).
- **Analytics** (the phone's names): `account_created { method: email }`, `onboarding_started`, `onboarding_step_completed { step, step_name: reminder_setup | first_save_prompt | get_the_app }` (not sent for a skipped step), `onboarding_skipped { from_step }`, `onboarding_completed`, `notification_reminder_set { hour, days_count }` for the reminder chosen in step 1.

## 4. Realtime

`services/realtime.ts` (ADR-0013) owns one app-global channel, `library-sync:<userId>`, with `postgres_changes` on `saves` and `categories` (insert, update, delete; inserts and updates filtered to the person's `user_id`, deletes unfiltered because Supabase can't filter them). Each event becomes one savesStore call, which re-derives the visible list once (ADR-0012):
- **saves insert, or update with `deleted_at` empty** → `upsertSave`: the row is mapped to the card shape (`category_id` → `{id, name}` from the loaded Categories) and merged, or added on top if this device doesn't have it (a Save from another device, or an undo made elsewhere). A Category this device hasn't loaded yet triggers a Category reload first, then a full Library reload if it still can't be placed.
- **saves update with `deleted_at` set, or delete (nightly purge)** → `removeSave` (also drops it from a multi-select and its cached thumbnail). Unknown ids are ignored.
- **categories update** → `applyCategoryChange` renames the tab and every card showing it; **delete** → `removeCategory` (back to All if it was open; its Saves arrive separately as moves to Other).
- Counts, slugs, new Categories and order come from a debounced (600 ms) `GET /categories` after any change that moves a count: a new or removed Save, a status or Category change, or the AI finishing. A device's own echoed changes don't trigger it, because its optimistic state already matches.
- If the channel rejoins after a dropped connection, the Library, Categories and the account reload once. App foreground already reloads (the account too).

Subscribed while HomeScreen is mounted and a user session exists; idempotent resubscribe; torn down on unmount/sign-out. Needs `20261202_realtime_sync.sql` (categories and users in the publication). **Realtime over polling, always.**

**Account data (#26):** the same channel listens for `users` UPDATE on the person's own row (`id=eq.<userId>`). The row isn't mapped: a debounced (600 ms) re-read of `GET /users/me` does the work, so a burst of writes (a Save, then its count) costs one read, and server-worked values (a lapsed Streak, banner flags, a pending deletion) stay the server's. On the phone this is `authStore.refreshProfile()`, which merges into `user`; on the web, `libraryStore.loadProfile()`. Both drop a read that a newer read or this device's own change has overtaken (that change's own update follows). What follows live:
- **Plan:** `subscriptionStatus` changes drive `subscriptionStore.setServerFlags` (App.tsx), so Pro bought in the web app unlocks Pro on an open phone; the web's `hasProFeatures` reads the profile.
- **Streak:** the phone's flame follows `user.streakCount`; the web's header reads `profile.streak_count`. Neither celebrates a Streak counted on the other device (`streak_new_day` is only in the `opened` response, §3.11).
- **Name and photo:** the phone's Profile screen shows the account's (its name field follows unless it's being edited); the web's Settings shows the profile unless something is typed.
- **Reminders and Morning Digest:** the phone's ReminderSettings shows the account's values from `authStore` (re-read on open) unless it has unsaved changes; after a save it shows the saved values. The web's ReminderSection keeps drafts separate from the profile.
- **Analytics opt-out:** the phone keeps its device choice (AsyncStorage) in step with `users.analytics_opt_out`. At the first look at an account, opting out wins either way: a device opt-out the server hasn't heard of is re-sent (ADR-0024), and an account opt-out turns the phone's tracking off. After that, a change to the account's choice is followed both ways, and the Settings switch follows (`onOptOutChange`). The web follows the profile (ADR-0031).
- **Device preferences** (theme, view, sort) are on the device, not the account, and never change from here.

**Web app (#13):** `web/src/lib/realtime.ts` runs the same channel and row rules, routed into `web/src/lib/libraryStore.ts` (`upsertSave`, `removeSave`, `applyCategoryChange`, `removeCategory`, debounced `refreshCategories`). A live change that lands while a full load is in flight is replayed on top of that load's result, so an older response can't undo it. A browser tab can sleep, so the Library (and the account, for the Streak, #23) also reloads when the channel rejoins, when the tab becomes visible after ≥5 s hidden, and on the browser's `online` event. While offline, a "You're offline" banner shows and `isOnline` is false; actions are disabled because the web has no offline queue (ADR-0027). Signing out removes the channel and closes the socket.

## 5. Offline queue

`offlineQueue.ts` is the **sole owner** of AsyncStorage key `oshi_offline_queue` (ADR-0009). Enqueue when saving without network. Flush triggers: app-foreground, network-reconnect (NetInfo), and processor start — guarded by an `isProcessing` flag so concurrent triggers can't double-post. Failed items are written back for the next attempt. The iOS share extension writes to App Group key `oshi_pending_share`; `shareExtension.processPendingShares()` drains that into the offline queue and delegates the flush. UI shows "X saves syncing…" via a status listener.

## 6. Auth & security model

- Sign-in via Supabase Auth; JWT stored in **Expo SecureStore only** (never AsyncStorage). App uses the **anon** key; the **service-role** key exists server-side only, where `requireAuth` validates the JWT and sets `req.userId`.
- **Every protected query is scoped by `req.userId`** — cross-user access returns 404, not 403 (no existence leaks).
- apiClient: attaches JWT per request; on 401 performs one silent refresh (queueing concurrent requests), signs out if refresh fails.
- JWT is synced to the iOS App Group (`oshi_shared_session`) for the share extension: on sign-in, session restore, token refresh, foreground; cleared on sign-out.
- Rate limits (PRD §9): global limiter (120/min/user) + tighter per-route ones: 60/min/user on `POST /saves`, 10/min/IP on `POST /auth/signin` and 5/min/IP on `POST /auth/signup` (`authSignupLimiter`, added 2026-12-03: every sign-up creates an account and 11 Categories, and the web's `/sign-up` is public). Past a limit the server answers `429 RATE_LIMITED`; the phone and web sign-up forms both say "Too many attempts. Please wait a minute and try again." RevenueCat webhook authenticates via the `REVENUECAT_WEBHOOK_AUTH_HEADER` shared secret.
- RLS is enabled on every Supabase table.
- Every sign-in path (email, Apple, Google OAuth, session restore) loads the profile through one `authStore.fetchProfile()`. Token refreshes keep the loaded profile for the same account; they used to reset the plan to `'trial'` (FIX-20261124-03).
- **Signing out:** in both apps, **Sign out**, the sign-out after a failed token refresh, and **Keep it deleted and sign out** end only that device's session (Supabase `signOut({ scope: 'local' })`), so the other app stays signed in. Deleting the account, from either app, signs out every device (`scope: 'global'`), the other app included. Both apps take the choice explicitly: the phone's `authStore.signOut({ everywhere })` and the web's `signOutOfWeb({ everywhere })`; Supabase's own default, `global`, is never relied on. (Until 2026-12-03 the phone's sign-out used that default and also signed the web app out.)
- **Account restore (PRD §3.7.5):** if the signed-in account is pending deletion (`/users/me` → `account_deleted_at`), a root-level prompt offers "Restore my account" (`POST /users/me/restore`) or "Keep it deleted and sign out". After 30 days the purge removes the account.

## 7. Navigation gate & deep links

Root gate: `Main` renders only when `session !== null` **AND** `onboardingStore.isComplete` (ADR-0008) — account creation happens at onboarding step 5 of 9, so a session alone isn't enough. **Phone setup (#12):** signing in skips onboarding, so right after an email, Apple or returning-Google sign-in to an account whose profile says `has_push_token: false` (and `notification_permission` isn't `denied`), `authStore.needsPhoneSetup` is set and the gate shows `PhoneSetupScreen` instead of Main: the share sheet guide, then the notification request (Allow registers the token). Both can be skipped; finishing opens the Library. A restored session never sets it, and a new Google account doesn't either (it continues through full onboarding). Deep-link scheme `oshi://`: `library`, `library/:categorySlug`, `save/:saveId`, `settings/reminders`, `settings/subscription`, `auth/reset?token=…`; `oshi://notifications/enable` is intercepted to open OS notification settings. The middle tab is **Import** (ADR-0006); search lives inline in the Library header.

## 8. Notifications & reminder engine

- Cron (`cron/scheduler.ts`, UTC) runs **every minute**: users whose own clock (`users.timezone`) reads their reminder's local time and for whom today is in `reminder_days` get a push — **skipped** if they have zero unread saves or opened Oshi in the last 2 hours (`users.last_opened_at`, below). Notification deep-links to the category with most unread (`oshi://library/:slug`); opens are logged via `POST /notifications/log-open`.
- **Reminder times are local times (ADR-0032).** Both apps convert the picked time to UTC with today's offset and send that. The server works out the local time it stands for in `users.timezone` and stores both (`users.reminder_local_time`, "HH:MM", next to `reminder_time`). The local time is what fires, so a 19:00 reminder in New York arrives at 19:00 in winter and in summer, on the same local day. `reminder_time` in every API response is re-derived from the local time with today's offset, so both apps (which convert back with today's offset) always show 7:00 PM. India and other zones without daylight saving behave exactly as before. On the night clocks spring forward, a time in the skipped hour (New York 02:30) fires at the end of the gap (03:00). On the night they go back, a time in the repeated hour (01:30) fires once, the first time round. After travel the reminder stays at the same local time in the new zone, like the Morning Digest. **No local time yet:** an account still on the `UTC` default zone (neither app has reported its zone) stores no local time, and its UTC time fires as it is, as before. When either app first reports a zone, that time becomes the local time it is there, at the same moment (the "opened Oshi" report below does this). Until 2026-12-04 the server fired at the stored UTC time, so reminders moved an hour at each clock change (FIX-20261204-01).
- **Reminder days are local days.** Both apps convert the reminder *time* to UTC but send the *days* as the person chose them, so "today" is the day in the person's own time zone (`users.timezone`) at the minute the reminder runs, not the UTC day (`isReminderDay` in `services/notificationService.ts`). In India (UTC+5:30) a Monday 01:00 reminder is stored as `19:30:00+00` and runs at 19:30 UTC on Sunday, which counts as Monday; in Los Angeles a Monday 21:00 reminder runs at 05:00 UTC on Tuesday, which counts as Monday. An unknown zone, or the `UTC` default, falls back to the UTC day. The same rule covers per-category reminders and the in-app toast check (`GET /notifications/pending`: a reminder that fell due in the last 5 minutes, by the cron's rules for time and day, judged at the minute it fell due, so a 23:58 reminder still counts at 00:01). Until 2026-12-03 the server compared the UTC day, so these reminders came on the wrong day or not at all (FIX-20261203-03).
- **"Opened Oshi"** (`users.last_opened_at`, PRD §3.4.2) comes from both apps, at most once every 5 minutes each, best-effort with no error shown. The phone (`app/src/services/presence.ts`, started by `AuthInitialiser` while signed in) sends `PATCH /users/me { last_opened_at, timezone }` at sign-in or launch, every time the app returns to the foreground, and when the connection comes back after a failed report. It sends nothing while in the background. The web app sends the same from its pages (§3.7). Both carry the device's time zone, so `users.timezone` follows the phone after travel without a relaunch; if the server refuses the zone name, it is dropped and the time still goes. Until 2026-12-03 the phone never sent `last_opened_at`, so only web use skipped a reminder (FIX-20261203-04).
- **Per-category reminders (Pro, PRD §3.7.2):** a category with `reminder_override_time` gets its own push at that time, on the user's reminder days (local, as above) and under the same skip rules. It is a local time too (`categories.reminder_override_local_time`, in the owner's `users.timezone`, with the same rules as the daily reminder). Pro users' daily reminder then features only categories without their own time. "Pro" here is §9's `hasProAccess`, so a cancelled Pro keeps them until it ends. Overrides left after a downgrade are ignored, not deleted. Set from Settings → edit category.
- **Taps:** every push carries `{ url, notification_log_id, notification_type }` (ADR-0022). A tap opens `url` through the navigation linking config, both cold and warm, and calls `POST /notifications/log-open`. Times are edited in local time and sent in UTC via `utils/reminderTime` (the server keeps the local time, above); days are stored as chosen, in local terms.
- Monthly cron `0 0 1 * *` resets every user's `items_saved_this_month` to 0.
- Nightly 02:00 UTC dead-link checker updates `link_status`.
- **The Trial's end (#29, PRD §3.4.3, §8.1).** Every new account's 7-day Trial schedules two delayed jobs on the `notification-scheduler` queue when the account is made (`services/userProvisioning.ts`: email sign-up on either app, and the first Google or Apple sign-in); a store trial (RevenueCat TRIAL_STARTED) schedules the same two (`services/trial.ts scheduleTrialNotifications`). 24 hours before the end: "Your Oshi Pro trial ends tomorrow" push. At the end: the "ends today" push and `trial_expiry_banner_due`. Each job checks the account when it fires and sends nothing after buying Pro or once a later trial has replaced this one. A cron runs every minute and sets accounts whose Trial is over to `free` with no expiry (`trial_started_at` stays). Pro has already stopped at the end by then, because §9's rule reads the dates. Live Sync carries the change to both apps within seconds. A run missed while the server was down is caught up on the next one. Until 2026-12-04 the Trial never ended: `trial` always had Pro, nothing set `free`, and only store trials scheduled the notifications (FIX-20261204-03).
- **Morning Digest** (Pro, opt-in via `PATCH /notifications/settings { morning_digest }`, 403 without Pro): a cron checks every minute for users with Pro (§9 `hasProAccess`: Pro, Trial, or a cancelled Pro until it ends) with the toggle on whose local time (`users.timezone`) is 08:00, and pushes a summary of what they saved during their previous local day, from its real local midnight to today's. On the day the clocks change, that midnight was 7 or 9 hours before 08:00, not 8, and the day itself is 23 or 25 hours (until 2026-12-04 the window was always the 24 hours ending 8 hours before, an hour off on those days, FIX-20261204-02). It goes every day: reminder days don't apply. Nothing is sent if they saved nothing. Logged as `morning_digest`.
- The reminder editor is one component (`components/ReminderSettings`), rendered both inline in Settings and as the `oshi://settings/reminders` screen.

- **Server-side analytics (ADR-0024):** the backend tracks subscription lifecycle, AI outcomes and pushes sent. It needs `POSTHOG_API_KEY`, and it skips users with `analytics_opt_out` (synced from the app's toggle).

## 9. Monetization rules

| Tier | Saves | Custom categories | Extras |
|------|-------|-------------------|--------|
| Free | 20/month | 3 | basic reminders |
| Trial (7d, auto on signup) | unlimited | unlimited | all Pro |
| Pro | unlimited | unlimited | priority AI queue, morning digest, per-category reminders |
| Cancelled Pro, until `subscription_expires_at` | unlimited | unlimited | all Pro, then the Free plan |

**Who has Pro** (PRD §3.7.4, §8.1): one rule, `hasProAccess` in `backend/src/services/planAccess.ts`. `pro` has Pro. `trial` has Pro until the Trial ends (`trialEndsAt`: `subscription_expires_at` for a store trial, else `trial_started_at` + 7 days; a `trial` with neither date has ended), then the trial-end cron sets `free` (§8). `cancelled` (RevenueCat CANCELLATION or TRIAL_CANCELLED) keeps Pro while `subscription_expires_at` is in the future, the end of the period already paid for; EXPIRATION later sets `free`. Because the date is checked too, a late or missed EXPIRATION webhook can't leave anyone on Pro after their time is up, and a cancelled account with no stored expiry counts as Free. Every server Pro check uses it: the monthly save limit and the over-3-custom-Categories save block (`POST /saves`), the priority AI queue (`POST /saves`, `POST /saves/:id/retry`), the Category limit (`POST /categories`), Category reminder times (`PATCH /categories/:id`), the Morning Digest (`PATCH /notifications/settings` and its cron), the per-Category reminder cron and the daily reminder skipping Categories with their own time, and `downgrade_banner_due` on `GET /users/me`. Crons use the same rule as a Prisma filter (`proAccessWhere`) or SQL (`proAccessSql`). The phone (`app/src/utils/plan.ts`) and the web (`hasProAccess` in `web/src/lib/plan.ts`, behind `hasProFeatures`) copy it from `subscription_status`, `subscription_expires_at` and `trial_started_at`. Both show a Trial that's over as the Free plan. Both show a cancelled Pro as "Pro (cancelled)" with its end date ("Pro until <date>" in the web's Settings, "Pro stays active until <date>, then you move to Free." on the phone's Subscription screen), and once that date passes they show the Free plan, even before the server's status says `free`.

**Custom categories:** the free limit is 3 categories the user *creates*; the 11 seeded defaults are `is_system_default = true` and never count (ADR-0019).

**Paywall** (ADR-0018): every trigger goes through `services/paywall.ts openPaywall(trigger)`. The two limit codes (`SAVE_LIMIT_REACHED`, `CATEGORY_LIMIT_REACHED`, both 403) open it automatically from `apiClient`'s response interceptor, and the request still rejects so the caller can react: Import stops the batch, the share sheet shows a limit message instead of queueing, and Settings closes its new-category sheet. Other triggers are Settings → Upgrade to Pro, the Morning Digest toggle for free users, the trial-banner CTA, and the Subscription screen. It never opens twice, never before navigation mounts, and never for background requests marked `skipPaywall` (offline-queue flushes, whose over-limit items stay queued until an upgrade or the monthly reset). The headline matches the trigger, and PostHog `paywall_viewed` records it. **Library monetization banners (ADR-0023):** day-5 upsell for accounts still inside their **Trial** (account ≥ 5 days; trigger `upsell_banner`; snoozed 7 days); free-plan banner for accounts without Pro (`free`, or a cancelled Pro past its end date) ("You're on the free plan — some features are limited. Upgrade to Pro."; dismissible once per session; trigger `downgrade_banner`); the trial-expiry banner (only on the day the Trial ended, never with Pro) wins over both. Payments entirely via RevenueCat (webhook updates `subscription_status`). A downgrade **preserves all content**. It blocks new saves beyond the monthly limit, new custom categories beyond 3, **and new saves while the user holds more than 3 custom categories** (PRD §3.7.4; 403 `CATEGORY_LIMIT_REACHED`). Signup seeds **11 default categories** and starts the trial. Streaks are Duolingo-style hard reset, counted by the server (`services/streakService.ts`, ADR-0029): an `opened` engagement signal counts the day in `users.timezone` in one atomic UPDATE and returns `streak_count` and `streak_new_day` (true only for the day's first open, #23); reads (`GET /users/me`) show 0 once a day has been missed. The phone shows it in the Library header (`StreakDisplay`) and Profile from `subscriptionStore.streakCount`, celebrates only when a signal's response has `streak_new_day` and a milestone count (so a milestone isn't celebrated on both apps; the web does the same, §3.11), and PATCHes the device's time zone when it differs from the profile's.

## 10. Performance targets (PRD §10)

- `POST /saves` response: **<300ms** (AI is always async).
- AI completion p95: **≤30s** free, **≤5s** Pro (priority queue, higher concurrency; worker rate-limited to 30 jobs/min for OpenAI).
- Share-extension cold start target <1.5s (in progress).
- `limit=500` fetch-all is the accepted trade-off for libraries under ~500 saves (ADR-0001).

## 11. Environment invariants

- `DATABASE_URL` **must** carry `?pgbouncer=true`; migrations use `DIRECT_URL` (PgBouncer blocks advisory locks).
- `User.id` **is** the Supabase Auth UUID.
- Enum-ish columns are plain strings enforced by Supabase CHECK constraints, not Prisma.
- Backend strictness includes `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` — patterns like `req.params['id'] as string` and conditional spreads are deliberate.

---

| Doc version | Date (UTC) | Change |
|-------------|------------|--------|
| 1.0 | 2026-09-18 17:32 | Initial behaviour reference. |
| 1.1 | 2026-09-18 18:35 | Restore endpoint, uniform invalidation contract, purge-job caveat. |
| 1.2 | 2026-11-23 04:11 | Paywall wiring and the custom-category limit. |
| 1.3 | 2026-11-23 04:23 | Morning Digest, shared reminder editor, day-5 upsell banner. |
| 1.4 | 2026-11-23 07:05 | Nightly purge; category management through savesStore. |
| 1.5 | 2026-11-24 04:48 | Account restore, profile kept on refresh, per-category reminders, notification tap routing and open logging. |
| 1.6 | 2026-11-24 16:23 | Banner audiences (ADR-0023), downgraded save block, server-side analytics. |
| 1.7 | 2026-11-30 13:30 | Search covers notes and every category, highlights title matches, has a no-results state (FIX-20261130-02). |
| 1.8 | 2026-12-02 | Web reading panel (§3.3, #14) and adding links on the web (§3.4, #15). |
| 1.9 | 2026-12-02 | Search, filters, sort and view on the web (§3.5, #16). |
| 2.0 | 2026-12-02 | Managing Categories on the web (§3.6, #17). |
| 2.1 | 2026-12-02 | Settings on the web, and the web reporting "opened Oshi" (§3.7, §8, #18). |
| 2.2 | 2026-12-02 | Password reset, account deletion and restore on the web; sign-out scope (§3.8, §6, #19). |
| 2.3 | 2026-12-02 | Usage and error tracking on the web (§3.9, #21, ADR-0031). |
| 2.4 | 2026-12-02 | Many Saves at once and keyboard shortcuts on the web (§3.10, #22). |
| 2.5 | 2026-12-02 | The Streak on the web, `streak_new_day`, compact header on small screens (§3.11, §4, §9, #23). |
| 2.6 | 2026-12-02 | Signing up and onboarding on the web, and the phone app banner (§3.12, #24). |
| 2.7 | 2026-12-03 | The phone's sign-out ends only its own session; deleting the account still signs out every device (§6). |
| 2.8 | 2026-12-03 | Reminder days are judged in the person's own time zone, and the phone reports "opened Oshi" on every foreground (§8, FIX-20261203-03/04). |
| 2.9 | 2026-12-03 | Account data syncs live between the apps: plan, Streak, name, photo, reminders, Digest, analytics opt-out (§4, #26). |
| 3.0 | 2026-12-04 | Reminder times are local times in the account's time zone and keep them through daylight-saving changes; the Morning Digest's "yesterday" runs from real local midnight (§3.7, §8, ADR-0032, FIX-20261204-01/02). |
| 3.1 | 2026-12-04 | A cancelled Pro keeps Pro until `subscription_expires_at`: one `hasProAccess` rule on the server, phone and web, including the atomic save-limit claim (§9, §8, §3.7, §2.1); dropped the stale "per-category reminders not implemented" footnote. |
| 3.2 | 2026-12-04 | The 7-day Trial ends: Pro until `trial_started_at` + 7 days (or a store trial's end) on the server, phone and web, a trial-end cron setting `free`, the Trial's notifications scheduled at sign-up, and the end-day banner limited to that day (§8, §9, §3.7, #29, FIX-20261204-03). |
