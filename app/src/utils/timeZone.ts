/**
 * The device's IANA time zone (e.g. "Asia/Kolkata"), or null if the JS engine
 * can't tell. The server judges reminder days, counts the Streak and sends the
 * Morning Digest in `users.timezone` (ADR-0029, PRD §3.7.2), so the app keeps
 * it in step: every "opened Oshi" report carries it (services/presence.ts).
 */
export function deviceTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone.length > 0 ? zone : null;
  } catch {
    return null;
  }
}
