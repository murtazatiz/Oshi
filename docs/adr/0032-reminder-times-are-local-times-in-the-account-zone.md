# ADR-0032 — Reminder times are local wall-clock times in the account's time zone

**Status:** Accepted · **Decided:** 2026-12-04 · **Refines:** PRD §3.4.1 ("Stored as UTC in users.reminder_time")

## Context
Both apps let the person pick a local time, convert it to UTC with *today's* offset and store it (`users.reminder_time`, `categories.reminder_override_time`, "HH:MM:00+00"). The cron fired at that UTC hour:minute. In a zone with daylight saving, a fixed UTC time moves by an hour at every clock change: 19:00 in New York in winter is 00:00 UTC, which is 20:00 in summer. Near midnight it can also land on the next local day. Reminder days were already judged in `users.timezone` (FIX-20261203-03), and the Morning Digest and the Streak already follow it.

## Decision
- A reminder is a **wall-clock time in the account's time zone** (`users.timezone`). The server stores it next to the UTC time: `users.reminder_local_time` and `categories.reminder_override_local_time` ("HH:MM"). The cron fires when the person's own clock reads it. On the night clocks spring forward, a time in the skipped hour fires at the end of the gap. On the night they go back, a time in the repeated hour fires once.
- **The apps don't change.** They keep sending UTC with today's offset. The server works out the local time from the account's zone when the time is saved. Every read re-derives the UTC time from the local time with today's offset (`reminder_time`, `reminder_override_time` in the API), so the apps' own conversion always shows the picked time.
- The UTC columns are still written with every change, so an older server still works.
- **When the zone changes, a local time stays local.** A 19:00 reminder stays at 19:00 after travel, like the Digest's 08:00.
- **An account still on the `UTC` default has no local time.** The server doesn't know its zone yet, so its UTC time fires as it is, as before. When either app first reports a zone, that time becomes the local time it is there, keeping the same moment. A local time is NULL only in this case, and for overrides that aren't set.
- Existing times are tied to the local time they give today (a hand-run backfill after the deploy), so nobody's reminder moves now.

## Considered Options
- **Re-derive the UTC time when the offset changes** (a job that rewrites `reminder_time` at each clock change): it needs to know the local time anyway, and a missed run (the free Render plan sleeps) leaves a time an hour off for good.
- **Apps send the local time and zone with each change:** exact even before the zone is reported, but phone builds already installed would still send UTC, so the server needs this fallback either way. Possible later as an addition.
- **Keep the moment fixed when the zone changes** (a traveller's reminder stays at the same UTC instant): stable when two devices report different zones, but a 19:00 reminder turns into 00:00 after a flight, unlike the Digest.

## Consequences
- Two nullable columns (`20261204_local_reminder_times.sql` before the deploy, `…_backfill.sql` after it).
- If the phone and a browser report different zones (for example a privacy browser that reports `UTC`), the reminder follows whichever reported last. The Digest and the Streak already behave this way.
- If a time is changed before the device's new zone has reached the server (offline right after a flight), it is read in the old zone until the person picks it again.
