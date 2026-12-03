/**
 * "Opened Oshi" from the phone (PRD §3.4.2). The server skips a daily reminder
 * when Oshi was opened in the 2 hours before it (`users.last_opened_at`), so
 * the phone reports it whenever the app comes to the foreground while signed
 * in, at most once every 5 minutes. The web app does the same from its pages
 * (web/src/lib/presence.ts).
 *
 * Each report also carries the device's time zone. The server judges reminder
 * days, the Streak and the Morning Digest's 08:00 in `users.timezone`, so it
 * follows the phone after travel without waiting for a relaunch.
 *
 * Best-effort: no error UI. A failed report is tried again at the next
 * foreground, or when the network comes back.
 */
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { apiClient, getApiError } from './apiClient';
import { deviceTimeZone } from '../utils/timeZone';

/** At most one report per this long (the server's rule is 2 hours). */
export const PRESENCE_INTERVAL_MS = 5 * 60 * 1000;

export interface PresenceOptions {
  /** Called after the server stored the device's time zone, so the profile can follow. */
  onTimeZoneSaved?: (timeZone: string) => void;
}

/**
 * Start reporting for the signed-in person: once now, then on every return to
 * the foreground. Returns the function that stops it (sign-out, or another
 * account signing in, which starts afresh and reports straight away).
 */
export function startPresence(options: PresenceOptions = {}): () => void {
  let lastSentAt = 0;
  let isSending = false;
  let isStopped = false;
  /** The server refused this device's zone name once; stop sending it. */
  let isZoneRefused = false;

  const send = async (at: Date): Promise<void> => {
    const lastOpenedAt = at.toISOString();
    const timezone = isZoneRefused ? null : deviceTimeZone();
    try {
      await apiClient.patch('/users/me', {
        last_opened_at: lastOpenedAt,
        ...(timezone ? { timezone } : {}),
      });
    } catch (err) {
      // A zone the server doesn't know must not cost the "opened" time.
      if (timezone && getApiError(err)?.code === 'VALIDATION_ERROR') {
        isZoneRefused = true;
        await apiClient.patch('/users/me', { last_opened_at: lastOpenedAt });
        return;
      }
      throw err;
    }
    if (timezone && !isStopped) options.onTimeZoneSaved?.(timezone);
  };

  const report = (): void => {
    // Not while the app is off screen (e.g. woken in the background).
    if (isStopped || AppState.currentState === 'background') return;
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
  };

  report();

  const appStateSub = AppState.addEventListener('change', (nextState) => {
    if (nextState === 'active') report();
  });

  // Opened while offline: report once the connection is back.
  let wasConnected = true;
  const netInfoUnsub = NetInfo.addEventListener((state) => {
    const isConnected = state.isConnected ?? false;
    if (!wasConnected && isConnected) report();
    wasConnected = isConnected;
  });

  return () => {
    isStopped = true;
    appStateSub.remove();
    netInfoUnsub();
  };
}
