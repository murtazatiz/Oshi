'use client';

/**
 * "Opened Oshi" from the web (#18). The phone reports last_opened_at when it
 * comes to the foreground (PRD §3.4.2), and the server skips a daily reminder
 * if Oshi was opened in the 2 hours before it. The web reports it too: when a
 * signed-in page loads, when its tab becomes visible, and while someone is
 * clicking or typing in it, at most once every few minutes. It sends the
 * browser's time zone with it, which the Morning Digest uses (8 AM local).
 *
 * Best-effort: a failed report is tried again at the next chance.
 */
import { api, ApiError } from './api';
import { browserTimeZone } from './reminderTime';

/** At most one report per this long (the server's rule is 2 hours). */
export const PRESENCE_INTERVAL_MS = 5 * 60 * 1000;

let lastSentAt = 0;
let isSending = false;
/** The server refused this browser's zone name once; stop sending it. */
let isZoneRefused = false;

async function send(at: Date): Promise<void> {
  const timezone = isZoneRefused ? null : browserTimeZone();
  const body = { last_opened_at: at.toISOString(), ...(timezone ? { timezone } : {}) };
  try {
    await api('/users/me', { method: 'PATCH', body });
  } catch (err) {
    // A zone the server doesn't know must not cost the "opened" time.
    if (timezone && err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
      isZoneRefused = true;
      await api('/users/me', { method: 'PATCH', body: { last_opened_at: at.toISOString() } });
      return;
    }
    throw err;
  }
}

/** Report now, unless a report went out in the last few minutes. */
export function reportOpened(): void {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  const now = Date.now();
  if (isSending || now - lastSentAt < PRESENCE_INTERVAL_MS) return;
  isSending = true;
  lastSentAt = now;
  send(new Date(now))
    .catch(() => {
      lastSentAt = 0; // Try again at the next chance.
    })
    .finally(() => {
      isSending = false;
    });
}

/** Start reporting for a signed-in page. Returns the function that stops it. */
export function startPresence(): () => void {
  reportOpened();
  const onVisibilityChange = (): void => {
    if (document.visibilityState === 'visible') reportOpened();
  };
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pointerdown', reportOpened, { passive: true });
  window.addEventListener('keydown', reportOpened);
  window.addEventListener('online', reportOpened);
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pointerdown', reportOpened);
    window.removeEventListener('keydown', reportOpened);
    window.removeEventListener('online', reportOpened);
  };
}

/** Sign-out: the next person in this tab reports straight away. */
export function resetPresence(): void {
  lastSentAt = 0;
  isZoneRefused = false;
}
