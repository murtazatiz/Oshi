/**
 * Streak counting (ADR-0029, PRD §3.4.4).
 *
 * A Streak is the number of days in a row on which the person opened at least
 * one Save, in either app, counted in their own time zone (`users.timezone`).
 * Only the server counts it, so the phone and web app always agree:
 *   - the 'opened' engagement signal advances it (recordOpenedDay)
 *   - every read decays it (displayedStreak): a stored count whose last opened
 *     day is before yesterday has lapsed and reads as 0, so a missed day shows
 *     without a nightly job.
 */
import { prisma } from '../lib/prisma';

/** True when `timeZone` is an IANA zone this server knows (e.g. "Asia/Kolkata"). */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The calendar date (YYYY-MM-DD) at `at` in an IANA time zone; UTC for an unknown zone. */
export function localDate(timeZone: string, at: Date): string {
  if (!isValidTimeZone(timeZone)) return at.toISOString().slice(0, 10);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** The day before a YYYY-MM-DD date. */
export function previousDate(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** The stored streak columns plus the zone they're counted in. */
export interface StoredStreak {
  streakCount: number;
  /** A Postgres `date`; Prisma returns it as midnight UTC of that day. */
  streakLastEngagedDate: Date | null;
  timezone: string;
}

/** The Streak as the person should see it at `now`: the stored count, or 0 once it has lapsed. */
export function displayedStreak(user: StoredStreak, now: Date = new Date()): number {
  if (user.streakLastEngagedDate === null || user.streakCount <= 0) return 0;
  const lastOpenedDay = user.streakLastEngagedDate.toISOString().slice(0, 10);
  const yesterday = previousDate(localDate(user.timezone, now));
  return lastOpenedDay >= yesterday ? user.streakCount : 0;
}

/** The current Streak for a person, as displayedStreak reads it. */
export async function currentStreak(userId: string, now: Date = new Date()): Promise<number> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { streakCount: true, streakLastEngagedDate: true, timezone: true },
  });
  return user ? displayedStreak(user, now) : 0;
}

/** What an 'opened' signal did to the Streak. */
export interface OpenedDayResult {
  /** The Streak after this signal */
  streakCount: number;
  /**
   * True only for the first opened Save of a local day: the one that moved the
   * Streak on (or started it again). The apps celebrate a milestone only then,
   * so a milestone reached on one device isn't celebrated again on the other.
   */
  isNewDay: boolean;
}

/**
 * Count `now`'s local day as a day with an opened Save and return the new Streak:
 * the same day changes nothing, the next day adds 1, and any later day starts
 * again at 1.
 *
 * It's one statement, so simultaneous signals (phone and web, two tabs) can't
 * double-count: the row is locked first (FOR UPDATE), so the second sees the
 * first's result, adds nothing and isn't a new day. The last opened day never
 * moves backwards (a time-zone change westwards).
 */
export async function recordOpenedDay(userId: string, now: Date = new Date()): Promise<OpenedDayResult> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  if (!user) return { streakCount: 0, isNewDay: false };

  const today = localDate(user.timezone, now);
  const yesterday = previousDate(today);
  const rows = await prisma.$queryRaw<Array<{ streak_count: number; is_new_day: boolean }>>`
    WITH before AS (
      SELECT streak_last_engaged_date AS last_day FROM users WHERE id = ${userId}::uuid FOR UPDATE
    )
    UPDATE users SET
      streak_count = CASE
        WHEN streak_last_engaged_date >= ${today}::date THEN GREATEST(streak_count, 1)
        WHEN streak_last_engaged_date = ${yesterday}::date THEN streak_count + 1
        ELSE 1
      END,
      streak_last_engaged_date = GREATEST(streak_last_engaged_date, ${today}::date)
    FROM before
    WHERE id = ${userId}::uuid
    RETURNING streak_count, (before.last_day IS NULL OR before.last_day < ${today}::date) AS is_new_day`;
  const row = rows[0];
  return { streakCount: row?.streak_count ?? 0, isNewDay: row?.is_new_day ?? false };
}
