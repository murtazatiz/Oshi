-- 2026-12-04 — Reminder times keep their local time when the clocks change (ADR-0032), step 1 of 2
--
-- RUN THIS IN THE SUPABASE SQL EDITOR *BEFORE* DEPLOYING THE BACKEND THAT
-- CONTAINS users.reminderLocalTime AND categories.reminderOverrideLocalTime IN
-- schema.prisma. Prisma names every model column in its queries, so until
-- these columns exist every users and categories query fails with "column ...
-- does not exist". The backend that's running now never reads them, so this
-- can run any time before the deploy. Safe to re-run. See ADR-0020.
--
-- Then deploy, then run 20261204_local_reminder_times_backfill.sql (step 2).
--
-- - users.reminder_local_time: the daily reminder's wall-clock time in
--   users.timezone, "HH:MM". This is what fires; reminder_time (UTC) stays,
--   written with every change.
-- - categories.reminder_override_local_time: the same for a Pro per-category
--   reminder, in the owner's users.timezone.
-- NULL in either means "not tied to a zone yet": the UTC time fires as it is,
-- exactly as before this change. Both start NULL here.

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS reminder_local_time text;

ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS reminder_override_local_time text;

-- Only "00:00" … "23:59" (the server writes nothing else)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.users'::regclass AND conname = 'users_reminder_local_time_check'
  ) THEN
    ALTER TABLE public.users
      ADD CONSTRAINT users_reminder_local_time_check
      CHECK (reminder_local_time IS NULL OR reminder_local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.categories'::regclass AND conname = 'categories_reminder_override_local_time_check'
  ) THEN
    ALTER TABLE public.categories
      ADD CONSTRAINT categories_reminder_override_local_time_check
      CHECK (reminder_override_local_time IS NULL OR reminder_override_local_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
  END IF;
END $$;
