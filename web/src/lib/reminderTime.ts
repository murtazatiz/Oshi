/**
 * Reminder times, exactly as the phone handles them (app/src/utils/reminderTime.ts):
 * sent in UTC as "HH:MM:00+00", edited in this browser's local time.
 * Conversions use today's date, so today's daylight-saving offset applies.
 * The server keeps the local time it stands for in the account's time zone and
 * returns reminder_time converted with today's offset, so a 7 PM reminder stays
 * at 7 PM when the clocks change (ADR-0032). Days are sent as chosen, as on the phone.
 */
import type { ReminderDay } from './types';

/** In the phone's order, Sunday first. */
export const REMINDER_DAYS: { value: ReminderDay; short: string; long: string }[] = [
  { value: 'sun', short: 'Sun', long: 'Sunday' },
  { value: 'mon', short: 'Mon', long: 'Monday' },
  { value: 'tue', short: 'Tue', long: 'Tuesday' },
  { value: 'wed', short: 'Wed', long: 'Wednesday' },
  { value: 'thu', short: 'Thu', long: 'Thursday' },
  { value: 'fri', short: 'Fri', long: 'Friday' },
  { value: 'sat', short: 'Sat', long: 'Saturday' },
];

const DAY_ORDER = REMINDER_DAYS.map((d) => d.value);

/** The phone's default for a new reminder (19:00 local). */
export const DEFAULT_LOCAL_TIME = '19:00';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** "HH:MM" from an <input type="time">, or null if it isn't a whole time. */
export function parseLocalTime(value: string): { hour: number; minute: number } | null {
  const match = /^(\d{2}):(\d{2})/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? { hour, minute } : null;
}

/** Local "HH:MM" → UTC "HH:MM:00+00" (the phone's localToUtcTimetz). */
export function localToUtcTimetz(localTime: string, now: Date = new Date()): string | null {
  const parsed = parseLocalTime(localTime);
  if (!parsed) return null;
  const local = new Date(now.getFullYear(), now.getMonth(), now.getDate(), parsed.hour, parsed.minute, 0, 0);
  return `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:00+00`;
}

/** UTC "HH:MM[:SS]+00" → local "HH:MM" (the phone's utcTimetzToLocal). */
export function utcTimetzToLocal(timetz: string, now: Date = new Date()): string {
  const [h, m] = timetz.split(':');
  const utc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Number(h ?? 0) || 0, Number(m ?? 0) || 0),
  );
  return `${pad(utc.getHours())}:${pad(utc.getMinutes())}`;
}

/** "7:30 PM" in this browser's own style (24-hour where that's the custom). */
export function formatLocalTime(localTime: string): string {
  const parsed = parseLocalTime(localTime);
  if (!parsed) return localTime;
  return new Date(2000, 0, 1, parsed.hour, parsed.minute).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** Days in the phone's order, without repeats or unknown values. */
export function normaliseDays(days: readonly string[]): ReminderDay[] {
  return DAY_ORDER.filter((d) => days.includes(d));
}

/** "Every day", "Weekdays", "Weekends" or "Mon, Wed, Fri". */
export function describeDays(days: readonly ReminderDay[]): string {
  const set = new Set(days);
  if (set.size === 7) return 'Every day';
  const weekdays: ReminderDay[] = ['mon', 'tue', 'wed', 'thu', 'fri'];
  if (set.size === 5 && weekdays.every((d) => set.has(d))) return 'Weekdays';
  if (set.size === 2 && set.has('sat') && set.has('sun')) return 'Weekends';
  return REMINDER_DAYS.filter((d) => set.has(d.value))
    .map((d) => d.short)
    .join(', ');
}

/** This browser's IANA time zone, or null if it can't say. */
export function browserTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && zone !== 'Etc/Unknown' ? zone : null;
  } catch {
    return null;
  }
}
