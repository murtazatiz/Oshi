-- 2026-12-04 — Reminder times keep their local time when the clocks change (ADR-0032), step 2 of 2
--
-- RUN THIS IN THE SUPABASE SQL EDITOR *AFTER* THE BACKEND WITH ADR-0032 IS
-- DEPLOYED (step 1, 20261204_local_reminder_times.sql, must have run before
-- that deploy). Run it soon after: until it runs, existing reminders work
-- exactly as before, so they still move by an hour at the next clock change
-- (late March in Europe and North America, April in Australia and Chile).
-- Safe to re-run: it only fills times that have no local time yet.
--
-- Why after the deploy: the backend running before it doesn't write the new
-- columns, so a reminder changed in between would keep a stale local time
-- from this script. The new backend writes both columns on every change.
--
-- What it does: ties each existing reminder time to the local time it gives
-- today in the account's time zone, so nobody's reminder moves now. Settings
-- in both apps already show that local time (they convert with today's
-- offset), and from now on it stays put. A reminder saved before the last
-- clock change has been arriving an hour off since then; it keeps the time it
-- has now, which is what Settings shows, and the person can pick again.
--
-- Left alone (they keep firing at their UTC time, as before):
--   - accounts still on the "UTC" default time zone: the server doesn't know
--     their zone yet. It ties their times when either app first reports one.
--   - time zone names Postgres doesn't know (check 3 below counts them).

-- 1. Daily reminders
UPDATE public.users u
SET    reminder_local_time = to_char(
         ((((now() AT TIME ZONE 'UTC')::date
             + make_interval(hours => split_part(u.reminder_time::text, ':', 1)::int,
                             mins  => split_part(u.reminder_time::text, ':', 2)::int))
            AT TIME ZONE 'UTC')
           AT TIME ZONE u.timezone),
         'HH24:MI')
WHERE  u.reminder_local_time IS NULL
  AND  u.timezone <> 'UTC'
  AND  EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = u.timezone);

-- 2. Pro per-category reminders, in the owner's time zone
UPDATE public.categories c
SET    reminder_override_local_time = to_char(
         ((((now() AT TIME ZONE 'UTC')::date
             + make_interval(hours => split_part(c.reminder_override_time::text, ':', 1)::int,
                             mins  => split_part(c.reminder_override_time::text, ':', 2)::int))
            AT TIME ZONE 'UTC')
           AT TIME ZONE u.timezone),
         'HH24:MI')
FROM   public.users u
WHERE  u.id = c.user_id
  AND  c.reminder_override_time IS NOT NULL
  AND  c.reminder_override_local_time IS NULL
  AND  u.timezone <> 'UTC'
  AND  EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = u.timezone);

-- 3. Check (read-only): what's left without a local time, and why
SELECT
  count(*) FILTER (WHERE reminder_local_time IS NOT NULL)                       AS daily_tied_to_local_time,
  count(*) FILTER (WHERE reminder_local_time IS NULL AND timezone = 'UTC')      AS daily_waiting_for_a_zone,
  count(*) FILTER (WHERE reminder_local_time IS NULL AND timezone <> 'UTC')     AS daily_unknown_zone_name
FROM public.users
WHERE deleted_at IS NULL;
