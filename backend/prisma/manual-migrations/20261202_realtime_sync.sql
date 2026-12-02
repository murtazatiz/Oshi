-- 2026-12-02 — Live Sync: Realtime change events for Categories and the account row (#10)
--
-- RUN THIS IN THE SUPABASE SQL EDITOR BEFORE INSTALLING A PHONE BUILD THAT
-- CONTAINS THE #10 REALTIME CHANGES. Supabase only sends change events for
-- tables in the `supabase_realtime` publication. Until `categories` is in it,
-- Category changes made on another device show up only on the next refresh,
-- as they do today. Nothing breaks if this runs late; it just isn't live yet.
-- No backend code depends on it. Safe to re-run. See ADR-0020.
--
-- - saves:      normally in the publication already (the "AI finished" card
--               update relies on it). Listed so a fresh project gets it too.
-- - categories: new. Create, rename, reorder and delete sync live.
-- - users:      new, for account-data Sync (#26). No app listens to it yet.
--
-- Row-level security (PRD §5.4) is what limits each person to their own
-- rows, so it's switched on again here. Turning it on twice is harmless.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['saves', 'categories', 'users'] LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;

ALTER TABLE public.saves      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users      ENABLE ROW LEVEL SECURITY;

-- Check: this should list categories, saves and users.
SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
ORDER BY tablename;
