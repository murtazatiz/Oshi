/**
 * Wall-clock time in IANA time zones, through Intl: the same source as the
 * Streak's localDate (streakService.ts), so every rule that follows
 * `users.timezone` agrees on what the time is. An unknown zone reads as UTC
 * everywhere here, as it does there.
 *
 * Daylight saving makes local time skip an hour in spring and repeat one in
 * autumn. Nothing here assumes a fixed offset: offsets are read at the instant
 * they apply.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
export const MINUTES_PER_DAY = 24 * 60;

const formatters = new Map<string, Intl.DateTimeFormat>();

/** One formatter per zone (zones come from users.timezone, validated on write). */
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached) return cached;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    formatter = formatterFor('UTC');
  }
  formatters.set(timeZone, formatter);
  return formatter;
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function zonedParts(timeZone: string, at: Date): ZonedParts {
  const parts = formatterFor(timeZone).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    // Some ICU versions print midnight as "24" even in h23
    hour: part('hour') % 24,
    minute: part('minute'),
    second: part('second'),
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** n mod m, always in [0, m). */
export function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

/** "HH:MM" for minutes after midnight. */
export function formatHhMm(minuteOfDay: number): string {
  const m = mod(minuteOfDay, MINUTES_PER_DAY);
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

export interface WallClock {
  /** The local calendar date, YYYY-MM-DD */
  date: string;
  /** Minutes after local midnight, 0–1439 */
  minuteOfDay: number;
}

/** What a clock in `timeZone` reads at `at` (to the minute). */
export function wallClock(timeZone: string, at: Date): WallClock {
  const p = zonedParts(timeZone, at);
  return {
    date: `${p.year}-${pad2(p.month)}-${pad2(p.day)}`,
    minuteOfDay: p.hour * 60 + p.minute,
  };
}

/** The zone's offset from UTC at `at`, in minutes (New York in winter: -300). */
export function utcOffsetMinutes(timeZone: string, at: Date): number {
  const p = zonedParts(timeZone, at);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const wholeSeconds = Math.floor(at.getTime() / 1000) * 1000;
  return Math.round((wallAsUtc - wholeSeconds) / MINUTE_MS);
}

/** `at` with its seconds dropped. */
export function startOfMinute(at: Date): Date {
  return new Date(Math.floor(at.getTime() / MINUTE_MS) * MINUTE_MS);
}

/**
 * The instant a clock in `timeZone` reads `minuteOfDay` on `isoDate`. For a
 * time the clocks skip, an instant next to the gap; for one they repeat, one
 * of the two.
 */
export function instantOfWallTime(timeZone: string, isoDate: string, minuteOfDay: number): Date {
  const wallAsUtc = Date.parse(`${isoDate}T00:00:00Z`) + minuteOfDay * MINUTE_MS;
  let instant = wallAsUtc - utcOffsetMinutes(timeZone, new Date(wallAsUtc)) * MINUTE_MS;
  instant = wallAsUtc - utcOffsetMinutes(timeZone, new Date(instant)) * MINUTE_MS;
  return new Date(instant);
}

/**
 * The first minute of `isoDate` in `timeZone`: local midnight, or the end of
 * the gap on a day whose clocks spring over midnight. Offsets lie within
 * -12h…+14h, so 15h before UTC midnight it is still the day before
 * everywhere and 13h after it the day has begun everywhere; the first minute
 * is found between the two.
 */
export function startOfLocalDay(timeZone: string, isoDate: string): Date {
  const utcMidnight = Date.parse(`${isoDate}T00:00:00Z`);
  let before = utcMidnight - 15 * HOUR_MS;
  let onOrAfter = utcMidnight + 13 * HOUR_MS;
  while (onOrAfter - before > MINUTE_MS) {
    const middle = before + Math.floor((onOrAfter - before) / 2 / MINUTE_MS) * MINUTE_MS;
    if (wallClock(timeZone, new Date(middle)).date >= isoDate) onOrAfter = middle;
    else before = middle;
  }
  return new Date(onOrAfter);
}

/** The day before a YYYY-MM-DD date. */
export function dayBefore(isoDate: string): string {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
}

/**
 * True when the wall-clock time at `at` was already shown earlier: the
 * autumn hour that repeats when clocks go back. No zone changes its clocks
 * twice in 3 hours, so the offset 3 hours ago is the one before any recent
 * change.
 */
function isRepeatedWallTime(timeZone: string, at: Date, now: WallClock): boolean {
  const offsetNow = utcOffsetMinutes(timeZone, at);
  const offsetBefore = utcOffsetMinutes(timeZone, new Date(at.getTime() - 3 * HOUR_MS));
  if (offsetBefore <= offsetNow) return false;
  const earlier = wallClock(timeZone, new Date(at.getTime() - (offsetBefore - offsetNow) * MINUTE_MS));
  return earlier.date === now.date && earlier.minuteOfDay === now.minuteOfDay;
}

/**
 * The local times ("HH:MM") that fall due in `timeZone` at the minute `at`,
 * for a job that runs every minute and fires each local time once a day:
 *   - normally just the current local time;
 *   - when clocks spring forward, the skipped times too (a 02:30 reminder in
 *     New York fires at 03:00 on that night instead of never);
 *   - when clocks go back, nothing during the repeated hour (a 01:30
 *     reminder fires once, the first time 01:30 comes round).
 */
export function dueLocalTimes(timeZone: string, at: Date): string[] {
  const minute = startOfMinute(at);
  const now = wallClock(timeZone, minute);
  if (isRepeatedWallTime(timeZone, minute, now)) return [];

  const previous = wallClock(timeZone, new Date(minute.getTime() - MINUTE_MS));
  const first = previous.date === now.date ? previous.minuteOfDay + 1 : 0;
  const times: string[] = [];
  for (let m = Math.min(first, now.minuteOfDay); m <= now.minuteOfDay; m++) times.push(formatHhMm(m));
  return times;
}
