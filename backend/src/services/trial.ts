import { prisma } from '../lib/prisma';
import { scheduleNotification } from '../queue';
import { trackServerEvent } from './analytics';
import { endedTrialWhere } from './planAccess';

// ─────────────────────────────────────────────────────────────────────────────
// The Trial's two ends (PRD §3.4.3, §8.1).
//
// Every new account starts a 7-day Trial (services/userProvisioning.ts); a
// trial started through the store comes in as RevenueCat's TRIAL_STARTED
// (routes/subscriptions.ts). Both schedule the same two notifications here.
//
// When a Trial is over, the trial-end cron (cron/scheduler.ts) moves the
// account to 'free'. Pro already stops at the Trial's end without it (the
// plan rule in planAccess.ts reads the dates); the write makes the stored plan
// say so, and Live Sync carries that users UPDATE to the phone and the web
// within seconds (#26).
// ─────────────────────────────────────────────────────────────────────────────

/** The warning goes 24 hours before the Trial ends (PRD §3.4.3). */
const TRIAL_WARNING_OFFSET_MS = 24 * 60 * 60 * 1000;

/** Most Trials ended in one cron run; the rest wait for the next minute. */
const TRIAL_END_BATCH = 500;

/**
 * Schedule the Trial's notifications: the push 24 hours before it ends
 * (skipped when that's already past) and the end-day push + Library banner.
 * The notification worker checks the account again when each one fires, so a
 * Trial that turned into Pro, or was replaced by a later one, sends nothing.
 */
export async function scheduleTrialNotifications(userId: string, endsAt: Date): Promise<void> {
  const endsAtMs = endsAt.getTime();
  const expiresAt = endsAt.toISOString();
  const warningAtMs = endsAtMs - TRIAL_WARNING_OFFSET_MS;

  if (warningAtMs > Date.now()) {
    await scheduleNotification(
      { userId, notificationType: 'trial_expiry_warning', expiresAt },
      warningAtMs,
    );
  }
  await scheduleNotification({ userId, notificationType: 'trial_expiry_day', expiresAt }, endsAtMs);
}

/**
 * Move every account whose Trial is over to the Free plan. Each account is
 * written on its own with the same test, so one that a webhook made Pro a
 * moment ago is left alone. Soft-deleted accounts are included: their plan
 * should be right if they're restored. Returns how many were moved.
 */
export async function endFinishedTrials(now: Date = new Date()): Promise<number> {
  const ended = await prisma.user.findMany({
    where: endedTrialWhere(now),
    select: { id: true },
    take: TRIAL_END_BATCH,
  });

  let moved = 0;
  for (const { id } of ended) {
    const { count } = await prisma.user.updateMany({
      where: { AND: [{ id }, endedTrialWhere(now)] },
      // 'free' has no expiry (as RevenueCat's EXPIRATION leaves it);
      // trial_started_at stays, so the apps know a Trial was had.
      data: { subscriptionStatus: 'free', subscriptionExpiresAt: null },
    });
    if (count === 1) {
      moved += 1;
      void trackServerEvent(id, 'trial_expired');
    }
  }
  return moved;
}
