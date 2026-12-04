/**
 * Reminder times on the server (ADR-0032).
 *
 * Both apps let the person pick a local time, convert it to UTC with today's
 * offset (app/src/utils/reminderTime.ts, web/src/lib/reminderTime.ts) and send
 * "HH:MM:00+00". A fixed UTC time drifts by an hour whenever the clocks
 * change, so the server also keeps the local wall-clock time it stands for,
 * in the account's time zone (`users.timezone`):
 *   - users.reminder_local_time            ← reminder_time
 *   - categories.reminder_override_local_time ← reminder_override_time
 * Reminders fire when the person's own clock reads that time, and every read
 * re-derives the UTC time from it with today's offset, so the apps (which
 * convert UTC back with today's offset) always show the time that was picked.
 *
 * The UTC columns are still written with every change (the UTC time at that
 * moment), so an older server keeps working, and they are what fires while a
 * time has no local time: one written while the account's zone was still
 * "UTC", the default before either app reports the device's zone. That time
 * keeps its UTC meaning until the first real zone arrives
 * (anchorOnTimeZoneChange), when it becomes the local time it is there.
 */
import type { Prisma } from '@prisma/client';
import {
  MINUTES_PER_DAY,
  dueLocalTimes,
  formatHhMm,
  instantOfWallTime,
  mod,
  utcOffsetMinutes,
  wallClock,
} from './zonedTime';

/**
 * users.timezone's default. An account still on it hasn't told the server its
 * zone, so its UTC times can't be tied to a local time yet.
 */
export const UNKNOWN_TIME_ZONE = 'UTC';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A reminder time as stored: the UTC time and, once known, the local time it stands for. */
export interface StoredReminderTime {
  /** "HH:MM:SS+00" (TIMETZ-style) */
  utc: string;
  /** "HH:MM" in users.timezone, or null while not tied to a zone */
  local: string | null;
}

/**
 * Minutes after midnight UTC for a TIMETZ-style time: "19:00:00+00",
 * "07:30:00+05:30", "19:00:00" (no offset = UTC). Null if it isn't a time.
 */
export function parseUtcMinutes(timetz: string): number | null {
  const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(?:([+-])(\d{2})(?::?(\d{2}))?)?$/.exec(
    timetz.trim(),
  );
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? 0);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const offsetHours = Number(match[5] ?? 0);
  const offsetMinutes = Number(match[6] ?? 0);
  if (offsetHours > 15 || offsetMinutes > 59) return null;
  const sign = match[4] === '-' ? -1 : 1;
  return mod(hour * 60 + minute - sign * (offsetHours * 60 + offsetMinutes), MINUTES_PER_DAY);
}

/** "HH:MM" → minutes after midnight, or null. */
export function parseLocalMinutes(hhmm: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? hour * 60 + minute : null;
}

/** Minutes after midnight UTC → "HH:MM:00+00", the shape the API contract uses. */
export function formatUtcTimetz(utcMinutes: number): string {
  return `${formatHhMm(utcMinutes)}:00+00`;
}

/**
 * The local time ("HH:MM") a UTC time stands for in `timeZone`, read the way
 * both apps wrote it: the local time on today's local date whose UTC time it
 * is. On the night clocks spring forward one UTC hour belongs to no local
 * time; the offset at `now` decides then.
 */
export function localTimeFromUtc(utcMinutes: number, timeZone: string, now: Date): string {
  const today = wallClock(timeZone, now).date;
  const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (const dayShift of [0, -1, 1]) {
    const candidate = wallClock(timeZone, new Date(utcMidnight + dayShift * DAY_MS + utcMinutes * 60_000));
    if (candidate.date === today) return formatHhMm(candidate.minuteOfDay);
  }
  return formatHhMm(utcMinutes + utcOffsetMinutes(timeZone, now));
}

/** The UTC time ("HH:MM:00+00") a local time is on today's local date in `timeZone`. */
export function utcTimetzFromLocal(localMinutes: number, timeZone: string, now: Date): string {
  const today = wallClock(timeZone, now).date;
  const instant = instantOfWallTime(timeZone, today, localMinutes);
  return formatUtcTimetz(instant.getUTCHours() * 60 + instant.getUTCMinutes());
}

/**
 * What to store for a UTC time an app sent ("HH:MM:SS+00"): the UTC time,
 * normalised to "+00", and the local time it stands for in the account's
 * zone (none while that zone is unknown). Null if `sent` isn't a time.
 */
export function reminderTimeToStore(sent: string, timeZone: string, now: Date = new Date()): StoredReminderTime | null {
  const utcMinutes = parseUtcMinutes(sent);
  if (utcMinutes === null) return null;
  return {
    utc: formatUtcTimetz(utcMinutes),
    local: timeZone === UNKNOWN_TIME_ZONE ? null : localTimeFromUtc(utcMinutes, timeZone, now),
  };
}

/**
 * reminder_time / reminder_override_time as the API returns them: the UTC
 * time the stored local time is today, so it follows daylight saving; the
 * stored UTC time unchanged while there is no local time.
 */
export function apiReminderTime(stored: StoredReminderTime, timeZone: string, now: Date = new Date()): string {
  if (stored.local === null) return stored.utc;
  const localMinutes = parseLocalMinutes(stored.local);
  return localMinutes === null ? stored.utc : utcTimetzFromLocal(localMinutes, timeZone, now);
}

/**
 * Whether the reminder falls due at the minute `at`: when the person's clock
 * reads its local time (once on a night clocks change, see dueLocalTimes), or
 * at its UTC time while it has no local time. The cron's SQL
 * (cron/scheduler.ts) selects by the same rule.
 */
export function isReminderDueAt(stored: StoredReminderTime, timeZone: string, at: Date): boolean {
  if (stored.local !== null) return dueLocalTimes(timeZone, at).includes(stored.local);
  const utcMinutes = parseUtcMinutes(stored.utc);
  return utcMinutes !== null && utcMinutes === at.getUTCHours() * 60 + at.getUTCMinutes();
}

/**
 * The (zone, local time) pairs due at `at` for the zones in use: the cron
 * matches rows against these. Usually one time per zone; more on the night a
 * zone's clocks spring forward, none in the hour they repeat.
 */
export function dueLocalTimePairs(timeZones: readonly string[], at: Date): { zones: string[]; times: string[] } {
  const zones: string[] = [];
  const times: string[] = [];
  for (const zone of timeZones) {
    for (const time of dueLocalTimes(zone, at)) {
      zones.push(zone);
      times.push(time);
    }
  }
  return { zones, times };
}

/**
 * When the account's zone changes, reminder times with no local time yet
 * (written while the zone was the "UTC" default) become the local time they
 * are in the new zone, so they keep firing at the same moment and from then on
 * keep that local time. Times that already have a local time keep it: a 19:00
 * reminder stays at 19:00 wherever the person is, like the Morning Digest's
 * 08:00. Run inside the transaction that changes users.timezone.
 */
export async function anchorOnTimeZoneChange(
  tx: Prisma.TransactionClient,
  userId: string,
  user: { reminderTime: string; reminderLocalTime: string | null },
  newTimeZone: string,
  now: Date = new Date(),
): Promise<void> {
  if (newTimeZone === UNKNOWN_TIME_ZONE) return;

  if (user.reminderLocalTime === null) {
    const utcMinutes = parseUtcMinutes(user.reminderTime);
    if (utcMinutes !== null) {
      await tx.user.update({
        where: { id: userId },
        data: { reminderLocalTime: localTimeFromUtc(utcMinutes, newTimeZone, now) },
      });
    }
  }

  const categories = await tx.category.findMany({
    where: { userId, reminderOverrideTime: { not: null }, reminderOverrideLocalTime: null },
    select: { id: true, reminderOverrideTime: true },
  });
  for (const category of categories) {
    const utcMinutes = category.reminderOverrideTime === null ? null : parseUtcMinutes(category.reminderOverrideTime);
    if (utcMinutes === null) continue;
    await tx.category.update({
      where: { id: category.id },
      data: { reminderOverrideLocalTime: localTimeFromUtc(utcMinutes, newTimeZone, now) },
    });
  }
}
