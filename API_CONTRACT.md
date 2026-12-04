OSHI
API Contract
Complete Request & Response Specifications for All Endpoints
Oshi v1.0  •  February 2026
Backend and Frontend must both reference this document
 
1. Global Conventions
Convention	Specification
Base URL (dev)	http://localhost:3000/api/v1
Base URL (staging)	https://oshi-staging.railway.app/api/v1
Base URL (production)	https://api.oshi.app/api/v1
Authentication	Bearer token in Authorization header: 'Authorization: Bearer [supabase_jwt]'
Content-Type	application/json for all requests and responses
Date format	ISO 8601: 2026-02-14T19:00:00.000Z
Pagination	cursor-based via ?cursor=[last_id]&limit=[n] (default limit: 20, max: 50)
Empty arrays	Return [] not null for empty collections
Null fields	Omit null optional fields from response rather than including them as null
2. Authentication Endpoints
POST /auth/signup
Request:
{ "email": "user@example.com", "password": "SecurePass1", "display_name": "Murtaza Rasheed" }
Response 201:
{ "user": { "id": "uuid", "email": "user@example.com", "display_name": "Murtaza Rasheed", "created_at": "2026-02-14T10:00:00Z" }, "session": { "access_token": "eyJ...", "refresh_token": "...", "expires_at": 1739534400 } }
On signup: backend automatically creates all 11 default categories for the user and sets trial_started_at = NOW(). The Trial lasts 7 days: Pro until trial_started_at + 7 days, then the server sets subscription_status = 'free' (see "Who has Pro", §6). The Trial's two notifications are scheduled at signup (PRD §3.4.3). [Updated 2026-12-04, #29: the Trial used to never end]
Errors: 409 if email already registered (body code VALIDATION_ERROR, statusCode 409); 429 RATE_LIMITED after 5 sign-ups a minute from one IP address (PRD §9, added 2026-12-03). Both apps show "Too many attempts. Please wait a minute and try again." for it.
Called by the phone app and, since 2026-12-02 (#24), the web app's /sign-up page, which hands the returned session to Supabase's cookie session and then sets the phone's default reminder (7 PM in the browser's time zone, every day) with PATCH /notifications/settings.
POST /auth/signin
Request: { email, password }
Response 200: same as signup response.
Errors: 401 INVALID_CREDENTIALS.
POST /auth/reset-password
Request: { email, app? }   — app: "phone" (default) or "web".
Response 200: { message: 'If an account with that email exists, a reset link has been sent.' }
Always returns 200 even if email not found (security: don't reveal whether email exists). 422 VALIDATION_ERROR for a malformed email.
Where the email's link goes (added 2026-12-02, #19): oshi://auth/reset (the phone app) unless app is "web"; then <web app>/reset-password, the web app's address being WEB_APP_URL, else the first WEB_APP_ORIGINS address. With neither set, a web request falls back to the phone link (and logs a warning).
The link's shape depends on the Supabase "Reset password" email template. With the link {{ .RedirectTo }}?token={{ .TokenHash }} it arrives as <redirect>?token=<token_hash>, which both apps send to POST /auth/update-password. With Supabase's default template it arrives as <redirect>#access_token=…&refresh_token=…&type=recovery (or #error_code=otp_expired once used or expired); the web app handles that shape too, by signing the browser in and changing the password through Supabase. The phone app needs the custom template.
POST /auth/update-password
Request: { token, new_password }   — token from the ?token= reset link (phone: oshi://auth/reset?token=, web: /reset-password?token=).
Response 200: { message: 'Password updated successfully. Please sign in with your new password.' }
Errors: 400 VALIDATION_ERROR when the token is invalid, used or expired (its message mentions the link); 422 VALIDATION_ERROR when new_password breaks the rules (at least 8 characters, with a number).
Signing out (added 2026-12-02, #19; updated 2026-12-03): the apps sign out through Supabase Auth, not this API. Both the phone app and the web app end only their own session (signOut scope 'local'), so signing out of one leaves the other signed in; that includes the sign-out after a failed token refresh and "Keep it deleted and sign out". Deleting the account (DELETE /users/me), from either app, then ends every session (scope 'global'), so both apps are signed out. Neither app relies on Supabase's default scope, which is 'global'.
(Added 2026-09-18: this endpoint existed in the flow but was undocumented; the backend previously served the email step at /auth/forgot-password and the token step at /auth/reset-password, contradicting this contract — both now conform.)
3. Saves Endpoints
POST /saves
Request:
{ "url": "https://www.instagram.com/reel/ABC123/", "source_app": "instagram" }
Response 201:
{ "id": "uuid", "url": "https://www.instagram.com/reel/ABC123/",   "platform": "instagram", "processing_status": "pending",   "saved_at": "2026-02-14T19:30:00Z", "category": { "id": "uuid", "name": "Other" } }
Free users who hold more than 3 custom categories (e.g. after a downgrade) get 403 CATEGORY_LIMIT_REACHED until they're back within the limit (PRD §3.7.4, added 2026-11-24). Backend immediately increments users.items_saved_this_month. If this exceeds 20 for free users, returns 403 SAVE_LIMIT_REACHED before creating the record.
Duplicate check: if URL already exists for this user, return 200 with existing save + field 'duplicate': true.
The URL is compared as sent, so clients send it as the person gave it (the web app only adds https:// to a bare address). source_app is accepted and not stored; the web app sends "web". Clients adding many links (the phone's Import screen, the web's Add links) send them one at a time, stay under the 60-a-minute POST /saves limit (the web paces itself at 50 a minute, and on 429 RATE_LIMITED waits 20 s and tries the same link again), and stop at the first SAVE_LIMIT_REACHED or CATEGORY_LIMIT_REACHED, since every later link would be refused too. (Added 2026-12-02, #15.)
GET /saves
Query parameters:
Parameter	Type & Description
category_id	UUID — filter by category. Omit for 'All' tab.
status	string — 'unread', 'done', 'skipped'. Omit for all statuses.
sort	string — 'ai_recommended', 'recent', 'oldest', 'shortest', 'manual'. Default: 'ai_recommended'. The phone app and the web app each send the person's sort, a Device preference kept on that device (the phone in AsyncStorage, the web in the browser's localStorage); it is never stored on the server, so each device keeps its own.
search	string — searches title, summary, notes, tags, creator_name
cursor	UUID — last save ID from previous page for pagination
limit	integer — default 20, max 500. The phone app and the web app ask for 500 with no category_id, status or search, and filter in memory (ADR-0001).
Response 200:
{ "saves": [     { "id": "uuid", "url": "...", "title": "How to think like Elon Musk",       "summary": "Five mental models used by top entrepreneurs.",       "thumbnail_url": "https://...", "platform": "youtube",       "content_type": "long_video", "category": { "id": "uuid", "name": "Business" },       "tags": ["business", "mindset", "productivity"],       "creator_name": "Valuetainment", "estimated_time_seconds": 840,       "processing_status": "complete", "status": "unread",       "link_status": "active", "saved_at": "2026-02-14T19:30:00Z",       "ai_confidence_score": 0.94 }   ],   "next_cursor": "uuid-of-last-item",   "total_count": 47,   "has_more": true }
PATCH /saves/:id
Request (all fields optional):
{ "status": "done", "category_id": "uuid", "user_note": "Watch this tonight", "manual_sort_order": 3 }
Response 200: full updated save object.
Setting status to 'done' automatically sets done_at = NOW(). Setting to 'skipped' sets skipped_at = NOW().
DELETE /saves/:id
Response 204: No Content.
Soft delete: sets saves.deleted_at = NOW(). Record excluded from all GET queries. Purged after 7 days by cron.
POST /saves/:id/restore
Response 200: full restored save object.
Clears deleted_at on a soft-deleted save (the undo path). Status and done/skipped timestamps are untouched by delete, so the save comes back exactly as it was. 404 if the save is not deleted, not owned, or already purged. (Added 2026-09-18 — undo-after-delete previously had no working server path, since PATCH filters deleted rows.) Clients send it only after their DELETE has finished: a restore that overtakes the delete finds nothing to restore (the web app waits for it, 2026-12-02, #14).
POST /saves/bulk
One change to many saves at once: the web app's multi-select and the undo of each bulk action (added 2026-12-02, #22). Registered before /saves/:id.
Request, one of:
{ "action": "status", "ids": ["uuid", …], "status": "done" }   // 'unread', 'done' or 'skipped'
{ "action": "move", "ids": ["uuid", …], "category_id": "uuid" }   // null: no category (undoing a move of a save that had none)
{ "action": "delete", "ids": ["uuid", …] }
{ "action": "restore", "ids": ["uuid", …] }
Response 200: { "ids": ["uuid", …] } — the saves actually changed.
ids: 1 to 500 UUIDs; repeats are ignored. The same rules as the single-save routes: status sets done_at / skipped_at as PATCH does (unread clears both); delete is a soft delete; restore clears deleted_at and, like POST /saves/:id/restore, should be sent only after the delete has finished. Ids that aren't the person's, or aren't in the state the action needs (already deleted for status/move/delete, not deleted for restore), are skipped rather than failing the request. 400 VALIDATION_ERROR for a bad body; 404 NOT_FOUND when move names a category that isn't the person's. Each changed row reaches other devices through Realtime as a normal saves UPDATE (§8), so the phone app needs nothing new. Smart-sort caches of every category involved are invalidated. One request instead of one per save, so a large selection stays inside the 120-a-minute limit. Undo of a status change or a move sends one request per earlier value (a batch can mix statuses or categories).
4. Categories Endpoints
GET /categories
Response 200:
{ "categories": [     { "id": "uuid", "name": "Business", "emoji": "💼",       "sort_order": 1, "is_system_default": true,       "unread_count": 12, "total_count": 34,       "reminder_override_time": null }   ] }
POST /categories
Request: { name, emoji?, sort_order? }
name is trimmed, then must be 1–50 characters (422 VALIDATION_ERROR otherwise). 409 CATEGORY_NAME_TAKEN when another of the user's categories already has that name, ignoring case and surrounding spaces; the message names the existing one: "You already have a Category called “Travel”." This is checked before the free-tier limit, so nobody is sent to the paywall for a category they already have. (Added 2026-12-03.)
Free tier: returns 403 CATEGORY_LIMIT_REACHED if user already has 3 custom categories (is_system_default=false). The 11 categories seeded at signup are is_system_default=true and never count toward the limit. (Clarified 2026-11-23: counting all categories would block every free user, since each starts with 11.)
Response 201: new category object.
PATCH /categories/:id
Request: { name?, emoji?, reminder_override_time?, sort_order? }. reminder_override_time is a Pro per-category reminder (PRD §3.7.2) in UTC "HH:MM:SS+00"; null clears it. Setting one on the free plan returns 403 FORBIDDEN; clearing is always allowed. Response 200: the category with real unread/total counts. (Validation and Pro rule added 2026-11-24.) Like the daily reminder_time (§5), it is kept as the local time it stands for in the user's timezone, which is what fires, and every category response returns the UTC time that local time is today, so it changes when the clocks do. An impossible time ("25:00:00+00") returns 422 VALIDATION_ERROR. (Local time 2026-12-04, ADR-0032.)
Reordering (phone and web): moving a category up or down sends two PATCHes that swap its sort_order with its neighbour's, so every other category keeps its stored place. The web app, when the two values are equal, sends sort_order for each category whose list position changed instead (added 2026-12-02, #17).
Names: the server finds "Other" by its exact name (POST /saves files new saves there, DELETE moves a deleted category's saves there, and it is the AI's fallback), and the AI matches category names ignoring case. So, when name is sent and differs from the current name (it is trimmed first, as in POST): on the category named "Other" → 422 VALIDATION_ERROR "“Other” can’t be renamed: Oshi puts Saves there when nothing else fits."; a name another of the user's categories has, ignoring case and surrounding spaces → 409 CATEGORY_NAME_TAKEN, as in POST. A category may change the case of its own name. Sending the current name unchanged is not a rename: older phone builds send name with every edit, including "Other" with a new emoji, and those still succeed, as does an emoji change on a category that already shares a name with another. Nothing is changed when a request is refused. The phone app and the web app check both rules before sending, with the same wording, and send name only when it changed ("Other" never sends one). (Web guards added 2026-12-02, #17; enforced by the server and the phone since 2026-12-03.)
DELETE /categories/:id
Backend: finds the user's 'Other' category. Moves all saves from deleted category to Other. Then deletes the category. Response 204. Deleting "Other" itself returns 422 VALIDATION_ERROR: "“Other” can’t be deleted: Oshi puts Saves there when nothing else fits."
5. Users Endpoints
GET /users/me
Response 200:
{ "id": "uuid", "email": "user@example.com", "display_name": "Murtaza",   "avatar_url": "https://supabase.co/storage/v1/object/sign/avatars/uuid/profile.jpg?token=...",   "subscription_status": "pro", "subscription_expires_at": "2026-03-14T00:00:00Z",   "streak_count": 7, "items_saved_this_month": 45,   "notification_permission": "granted", "has_push_token": true, "reminder_time": "19:00:00+00",   "reminder_days": ["mon","tue","wed","thu","fri","sat","sun"],   "morning_digest": false, "timezone": "Asia/Kolkata",   "analytics_opt_out": false, "trial_started_at": "2026-03-07T00:00:00Z" }
analytics_opt_out (added 2026-12-02, #18): the account's analytics opt-out (ADR-0024), which the web app's Privacy switch shows. The web app also obeys it: while it's true, the web sends no usage events and doesn't load its analytics at all (added 2026-12-02, #21, ADR-0031). trial_started_at is present once the account has had a Trial; the web app counts Trial days left from subscription_expires_at, or else trial_started_at + 7 days. Both are in every user object.
has_push_token (added 2026-12-02, #12): whether any phone ever registered a push token for the account (the token itself is never returned). The phone app shows its share-sheet and notification steps after signing in to an account where it's false, unless notification_permission is "denied". In every user object.
reminder_time is the UTC time the user's reminder is today: the server keeps the local time it was set to in the user's timezone and returns it converted with today's offset, so a New York 19:00 reminder reads "00:00:00+00" in winter and "23:00:00+00" in summer, and clients converting with today's offset always show 19:00. A reminder saved while timezone was still the "UTC" default is returned as stored until the first other timezone arrives. (Changed 2026-12-04, ADR-0032; before, the stored UTC time was returned and fired, so reminders moved an hour when the clocks changed.)
streak_count is read-time decayed (added 2026-12-02, ADR-0029): 0 when the last day a save was opened is before yesterday in the user's timezone, so a missed day shows as 0 without a nightly job. timezone is the IANA zone the server counts days in (default "UTC"); PATCH /users/me accepts timezone and returns 400 VALIDATION_ERROR for anything that isn't an IANA zone. The apps send the device's zone when it differs. The same two fields appear in every user object (PATCH /users/me, POST /users/me/restore).
Computed flags, present only when true: notification_reask_due, trial_expiry_banner_due (only on the day the Trial ended, its first 24 hours, and never on an account with Pro; updated 2026-12-04, #29), upsell_banner_due (accounts still inside their Trial whose account is ≥ 5 days old — PRD §8.3 day-5 soft upsell; the app snoozes it for 7 days on dismiss), downgrade_banner_due (free plan — PRD §3.7.4 banner; the app dismisses it per session). (Audiences revised 2026-11-24, ADR-0023.) (morning_digest and upsell_banner_due added 2026-11-23.)
First social sign-in (added 2026-11-30, ADR-0026): if the caller's Supabase account has no Oshi account yet (Google or Apple sign-in), this request creates it (user row, 11 default categories, 7-day trial) and the response carries just_created: true. Only that first response has the flag.
Account pending deletion (PRD §3.7.5): account_deleted_at and purge_after (ISO timestamps) are present while the account is soft-deleted but still restorable. (Added 2026-11-24.)
PATCH /users/me also accepts analytics_opt_out (boolean): mirrors the app's analytics toggle so server-side events respect it (added 2026-11-24, ADR-0024). The web app sets it from its Privacy switch (added 2026-12-02, #18).
PATCH /users/me last_opened_at (ISO 8601) records that the person opened Oshi; the daily reminder is skipped when it falls within the 2 hours before (PRD §3.4.2). The phone sends it with the device's timezone at sign-in, whenever it comes to the foreground and when its connection comes back, at most once every 5 minutes (added 2026-12-03; before that the phone never sent it). The web app sends it with the browser's timezone when a signed-in page loads, when its tab becomes visible and while it's being used, at most once every 5 minutes. In both apps, if the zone is refused, last_opened_at is sent alone (web added 2026-12-02, #18).
DELETE /users/me
Response 200: { message: 'Account deletion initiated. Your data will be permanently removed within 30 days.' }
Soft-deletes the account (PRD §3.7.5): it stays restorable for 30 days, then the nightly purge removes its Saves, Categories, photo and Supabase Auth account (ADR-0021). 404 NOT_FOUND if deletion is already pending. Both apps then sign out; the web app signs out every session (added 2026-12-02, #19).
POST /users/me/restore
Response 200: the user object. Clears deleted_at for an account pending deletion, inside the 30-day window. 404 NOT_FOUND if nothing is pending or the window has passed. (Added 2026-11-24.) Both apps offer it when GET /users/me shows account_deleted_at after signing in (web: added 2026-12-02, #19).
PATCH /notifications/settings
Request: { reminder_time?, reminder_days?, morning_digest? }   — at least one field. reminder_time is UTC "HH:MM:SS+00", the picked local time converted with today's offset (both apps do this); the server works out the local time it stands for in the user's timezone and keeps both. The local time is what fires: the reminder goes when the user's own clock reads it, so it keeps its local time when the clocks change. Where the clocks spring forward, a time in the skipped hour goes at the end of the gap; where they go back, a time in the repeated hour goes once. While timezone is still the "UTC" default (the device hasn't reported its zone), no local time is kept and the UTC time fires as sent; when PATCH /users/me first brings another timezone, it becomes the local time it is there, at the same moment. After that, a timezone change keeps the local time (a 19:00 reminder stays at 19:00 after travel). Other offsets are accepted and converted ("19:00:00+05:30" is stored as "13:30:00+00"); an impossible time returns 422 VALIDATION_ERROR. (Local time 2026-12-04, ADR-0032.) reminder_days is a non-empty array of "mon"…"sun", the person's local days: reminders check them in the user's timezone at the minute they run, so a Monday 01:00 reminder in India (stored as 19:30 UTC on Sunday) counts as Monday. (Local-day rule 2026-12-03; previously the UTC day was compared.)
Response 200: { reminder_time, reminder_days, morning_digest }   — reminder_time as GET /users/me returns it (today's UTC time for the kept local time).
morning_digest is Pro-only: setting it to true on the free plan returns 403 FORBIDDEN. When on, a push summarising yesterday's saves is sent at 08:00 in the user's timezone (none if nothing was saved). "Yesterday" runs from the previous local midnight to today's, so on a clock-change day it is 23 or 25 hours (fixed 2026-12-04). (morning_digest added 2026-11-23; PRD §6 lists this endpoint.)
Push notification data (all pushes, added 2026-11-24): { url, notification_log_id, notification_type }. On tap the app opens url as a deep link and sends notification_log_id to POST /notifications/log-open { notification_log_id }.
POST /users/avatar
Request: multipart/form-data with field 'avatar' containing the image file (JPEG or PNG; the apps aim for 500KB and the server accepts up to 600KB). The phone sends a 600px-wide JPEG; the web app sends a 600×600 JPEG cut from the middle of the photo (added 2026-12-02, #18).
Backend: uploads to Supabase Storage at path avatars/[user_id]/profile.jpg. Generates signed URL (expires 1 year). Updates users.avatar_url. Returns { avatar_url: '...' }.
6. Subscriptions Webhook
POST /subscriptions/webhook
Called by RevenueCat when subscription state changes.
Security: validate 'Authorization' header === process.env.REVENUECAT_WEBHOOK_AUTH_HEADER. Return 401 if mismatch.
Handled events and actions:
RevenueCat Event	Oshi Action
INITIAL_PURCHASE	Set status='pro', subscription_expires_at from event
RENEWAL	Update subscription_expires_at
CANCELLATION	Set status='cancelled', subscription_expires_at from event (end of the paid period). The account keeps Pro until then (PRD §3.7.4). [Updated 2026-12-03: was "status stays 'pro', set cancelled flag"; the PRD and the server use status='cancelled']
EXPIRATION	Set status='free'
TRIAL_STARTED	Set status='trial', trial_started_at=NOW(), subscription_expires_at = the store's trial end (7 days if absent); schedules the Trial's two notifications
TRIAL_CONVERTED	Set status='pro'
TRIAL_CANCELLED	Set status='cancelled', subscription_expires_at = trial end. Pro until then; EXPIRATION sets 'free'. [Updated 2026-12-03]
PRODUCT_CHANGE	Update to new product's expires_at
Response: always return 200 immediately to acknowledge. Process asynchronously if needed.
Who has Pro (added 2026-12-03): subscription_status 'pro'; 'trial' until the Trial ends (subscription_expires_at for a trial started through the store, else trial_started_at + 7 days; a 'trial' with neither has ended); or 'cancelled' while subscription_expires_at is in the future. Every Pro-only rule (Free limits, priority AI, Morning Digest, Category reminder times, downgrade_banner_due) uses this, and the apps read the plan the same way from GET /users/me's subscription_status, subscription_expires_at and trial_started_at. When a Trial ends, a cron sets subscription_status = 'free' and clears subscription_expires_at within a minute (trial_started_at stays); Live Sync carries that users UPDATE to both apps (§8). [Updated 2026-12-04, #29: 'trial' used to have Pro with no end]
7. Engagement Endpoint
POST /engagement/signal
Request: { save_id: 'uuid', action: 'opened' | 'skipped' | 'done' }
Backend: inserts row into user_engagement_signals. This feeds the AI smart sort algorithm.
Response 200: { recorded: true, streak_count: 4 }  ('opened' also returns streak_new_day: true | false)
streak_count is the Streak after this signal (added 2026-12-02, ADR-0029). 'opened' counts today towards it, in the user's timezone: the same day changes nothing, the next day adds 1, any later day sets it to 1. The update is a single atomic statement, so simultaneous signals from two devices count once. 'done' and 'skipped' don't change it and return the current value. streak_new_day (added 2026-12-02, #23; 'opened' only) is true only for the day's first opened Save, the one that moved the Streak on or started it again; the same atomic statement works it out, so of two simultaneous opens exactly one gets true. Clients celebrate a milestone (3, 7, 14, 30, 60, 100) only when streak_new_day is true and streak_count is a milestone, so a milestone reached on one device isn't celebrated again on the other. A client that gets no streak_new_day (an older server) celebrates when streak_count rises onto a milestone.
Call this from the mobile app and the web app: on 'opened' → when user taps a card to open detail view (web: once each time the reading panel opens a Save, including from a `?save=` address; added 2026-12-02, #14). On 'done' → when user marks done. On 'skipped' → when user marks skipped. Send it after the status PATCH succeeds.
8. WebSocket / Realtime
Oshi uses Supabase Realtime (not custom WebSockets) for live updates. This is how Sync works: a change made in either app, or by the server (AI worker, nightly purge), reaches every other signed-in device within seconds.
Tables in the `supabase_realtime` publication: `saves`, `categories`, `users` (manual migration `20261202_realtime_sync.sql`). Row-level security (PRD §5.4) limits each person to their own rows.
Client-side subscription (phone: app/src/services/realtime.ts; web: the same shape): one channel per signed-in person, `library-sync:<userId>`, with `postgres_changes` handlers for:
- `saves` INSERT and UPDATE, filtered `user_id=eq.<userId>`. An UPDATE that sets `deleted_at` is a soft delete: remove the Save. One that clears it is an undo: put the Save back.
- `saves` DELETE (nightly purge), unfiltered: Supabase can't filter deletes, and with RLS on, `payload.old` holds only `id`. Ignore ids the client doesn't hold.
- `categories` INSERT, UPDATE and DELETE, the same way. Deleting a Category moves its Saves to "Other"; those arrive as `saves` UPDATEs.
- `users` UPDATE, filtered `id=eq.<userId>` (added 2026-12-03, #26): the person's own account row changed (plan, Streak, name, photo, reminders, Morning Digest, analytics opt-out, Saves this month). Don't map the row: re-read `GET /users/me` (debounced, about 600ms), which works out what clients show (a lapsed Streak, the plan's banner flags, a pending deletion). A form with unsaved edits keeps them; it takes the new values once they're saved or discarded. Device preferences (theme, view, sort) aren't on the account and never arrive here.
Rows arrive as raw table rows: snake_case columns, `null`s included, `category_id` rather than a nested `category`. Clients map them to the §3/§4 shapes themselves and re-read `GET /categories` (debounced) for counts and slugs. After the channel rejoins following a dropped connection, the client reloads `GET /saves`, `GET /categories` and `GET /users/me` once, because events sent meanwhile are lost. The phone app also re-reads `GET /users/me` when it comes back to the foreground. The web app (web/src/lib/realtime.ts) also reloads when its tab becomes visible after being hidden for 5 seconds or more, and when the browser comes back online.

Revision history
Changes before 2026-12-04 are dated inline, next to the rule they changed.
| Version | Date (UTC) | Change |
|---------|------------|--------|
| 1.1 | 2026-12-04 | reminder_time and reminder_override_time are kept as local times in the user's timezone and returned as today's UTC time; impossible times return 422; a first non-default timezone ties earlier times to local time; the Morning Digest's "yesterday" runs from real local midnight (§4, §5, ADR-0032). |
