import { Worker, type Job } from 'bullmq';
import { redisConnection, QUEUE_NAMES, type NotificationJobData } from '../queue';
import { prisma } from '../lib/prisma';
import {
  sendTrialExpiryWarning,
  sendTrialExpiryDay,
} from '../services/notificationService';
import { Sentry } from '../services/sentry';
import { hasProAccess, PLAN_ACCESS_SELECT, trialEndsAt } from '../services/planAccess';

// ─────────────────────────────────────────────────────────────────────────────
// Notification Scheduler Worker
//
// Processes delayed BullMQ jobs from the 'notification-scheduler' queue.
// Jobs are enqueued by services/trial.ts scheduleTrialNotifications: when an
// account is created (its 7-day Trial) and on RevenueCat's TRIAL_STARTED.
//
// Job types:
//   trial_expiry_warning  — fires 24 h before trial ends (PRD §3.4.3)
//   trial_expiry_day      — fires at trial expiry; also sets banner flag
//
// Design decisions:
//   - Push token is read at fire time (not at schedule time) so that token
//     changes during the trial period are always honoured.
//   - State is re-validated at fire time: if the user has already bought
//     Pro, started a later Trial, or deleted their account, the job is
//     silently skipped. Each job carries the Trial end it was scheduled for.
//   - Worker concurrency = 5 (notification jobs are I/O-bound, not CPU-bound).
// ─────────────────────────────────────────────────────────────────────────────

/** Jobs can run a little off their time; a Trial end this close is the same one. */
const SAME_END_TOLERANCE_MS = 60 * 1000;

/**
 * Whether the account is still on the Trial ending at `expiresAt`: a Trial
 * (or a store trial cancelled before it ends, which keeps Pro until then)
 * with that end date. Not after buying Pro, a later Trial, or a paid period.
 */
function isOnTrialEnding(
  user: { subscriptionStatus: string; subscriptionExpiresAt: Date | null; trialStartedAt: Date | null },
  expiresAt: string,
): boolean {
  const endsAt =
    user.subscriptionStatus === 'trial'
      ? trialEndsAt(user)
      : user.subscriptionStatus === 'cancelled'
        ? user.subscriptionExpiresAt
        : null;
  if (endsAt === null) return false;
  return Math.abs(endsAt.getTime() - new Date(expiresAt).getTime()) <= SAME_END_TOLERANCE_MS;
}

async function handleTrialExpiryWarning(userId: string, expiresAt: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      ...PLAN_ACCESS_SELECT,
      id: true,
      notificationToken: true,
      notificationPermission: true,
      deletedAt: true,
    },
  });

  // Guard: user may have been deleted or upgraded since the job was scheduled
  if (!user || user.deletedAt !== null) {
    console.info(
      `[notif-worker] trial_expiry_warning skipped — user ${userId} deleted`,
    );
    return;
  }

  if (!isOnTrialEnding(user, expiresAt)) {
    console.info(
      `[notif-worker] trial_expiry_warning skipped — user ${userId} is no longer on that Trial`,
    );
    return;
  }

  if (user.notificationPermission !== 'granted' || !user.notificationToken) {
    console.info(
      `[notif-worker] trial_expiry_warning skipped — user ${userId} has no push token`,
    );
    return;
  }

  await sendTrialExpiryWarning({
    userId,
    token: user.notificationToken,
  });

  console.info(`[notif-worker] trial_expiry_warning sent to user ${userId}`);
}

async function handleTrialExpiryDay(userId: string, expiresAt: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      ...PLAN_ACCESS_SELECT,
      id: true,
      notificationToken: true,
      notificationPermission: true,
      deletedAt: true,
    },
  });

  if (!user || user.deletedAt !== null) {
    console.info(
      `[notif-worker] trial_expiry_day skipped — user ${userId} deleted`,
    );
    return;
  }

  // Still Pro just after this Trial's end: they bought Pro, a later Trial
  // replaced this one, or a paid period runs on. Clear any banner an earlier
  // job left, and send nothing. (Checked just after the end, in case the job
  // runs a moment early; the trial-end cron may already have set 'free'.)
  const justAfterEnd = new Date(Math.max(Date.now(), new Date(expiresAt).getTime() + 1000));
  if (hasProAccess(user, justAfterEnd)) {
    await prisma.user.update({
      where: { id: userId },
      data: { trialExpiryBannerDue: false },
    });
    console.info(
      `[notif-worker] trial_expiry_day skipped — user ${userId} still has Pro`,
    );
    return;
  }

  // sendTrialExpiryDay sets trialExpiryBannerDue = true regardless of push
  // delivery (PRD §3.4.3 — in-app banner is separate from push).
  const token = user.notificationToken ?? '';
  const hasToken =
    user.notificationPermission === 'granted' && user.notificationToken !== null;

  if (hasToken) {
    await sendTrialExpiryDay({ userId, token });
  } else {
    // No push token — still set the in-app banner flag
    await prisma.user.update({
      where: { id: userId },
      data: { trialExpiryBannerDue: true },
    });
  }

  console.info(`[notif-worker] trial_expiry_day processed for user ${userId}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Worker factory
// ─────────────────────────────────────────────────────────────────────────────

export function startNotificationWorker(): Worker<NotificationJobData> {
  const worker = new Worker<NotificationJobData>(
    QUEUE_NAMES.NOTIFICATION_SCHEDULER,
    async (job: Job<NotificationJobData>): Promise<void> => {
      const { userId, notificationType, expiresAt } = job.data;

      switch (notificationType) {
        case 'trial_expiry_warning':
          await handleTrialExpiryWarning(userId, expiresAt);
          break;

        case 'trial_expiry_day':
          await handleTrialExpiryDay(userId, expiresAt);
          break;

        default: {
          const _exhaustive: never = notificationType;
          console.warn(
            `[notif-worker] Unknown notification type: ${String(_exhaustive)}`,
          );
        }
      }
    },
    {
      connection: redisConnection,
      concurrency: 5,
    },
  );

  worker.on('failed', (job, err) => {
    console.error(`[notif-worker] Job ${job?.id ?? 'unknown'} failed:`, err);
    Sentry.captureException(err, {
      extra: { jobId: job?.id, jobData: job?.data as unknown },
    });
  });

  worker.on('error', (err) => {
    console.error('[notif-worker] Worker error:', err);
    Sentry.captureException(err);
  });

  console.info('[notif-worker] Notification scheduler worker started');
  return worker;
}

export async function stopNotificationWorker(
  worker: Worker<NotificationJobData>,
): Promise<void> {
  await worker.close();
  console.info('[notif-worker] Notification scheduler worker stopped');
}
