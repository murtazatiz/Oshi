# ADR-0029 — A streak counts days in a row on which a save is opened, in either app

**Status:** Accepted · **Decided:** 2026-12-01 (product owner, web app planning session) · **Changes:** PRD §3.4.4

## Context
PRD §3.4.4 grows the streak by 1 "each day the user opens the app via a reminder notification AND views at least one content detail", and resets it after a missed reminder day. The web app (ADR-0027) delivers no reminders, so web reading could never count under that rule. Someone with reminders off could never build a streak either. And nothing counted streaks: `users.streak_count` was shown in the phone app but never increased.

## Decision
- The streak is **days in a row on which the person opened at least one save**, in either the phone app or the web app. Arriving from a reminder is not required.
- Days follow the person's own time zone (`users.timezone`).
- A day with no opened save resets the streak to 0 (hard reset, no grace period, as before). Reminder days are not special: the rule ignores the reminder schedule.
- **The server counts it**, when either app reports a save being opened, so both apps always show the same number. The apps only display it and celebrate milestones (3, 7, 14, 30, 60, 100).

## Considered Options
- **PRD rule as written** (arrive via reminder): impossible on the web, so web readers lose their streak while using Oshi daily.
- **Reminder days only** (only the person's chosen reminder days count): respects their schedule, but anyone with reminders off, or using only the web, could never have a streak.

## Consequences
PRD §3.4.4 must be updated to match. A person with weekday-only reminders needs to open a save at the weekend to keep their streak. That's intended: the streak measures the reading habit, not reminder taps.
