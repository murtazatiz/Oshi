import cron from 'node-cron';
import { prisma } from '../lib/prisma';
import {
  sendDailyReminder,
  sendMorningDigest,
  getTopUnreadCategory,
  isReminderDay,
  type ReminderScope,
} from '../services/notificationService';
import { Sentry } from '../services/sentry';
import { purgeDeletedSaves, purgeDeletedUsers } from '../services/purgeService';
import { endFinishedTrials } from '../services/trial';
import { hasProAccess, proAccessSql, proAccessWhere } from '../services/planAccess';
import { dueLocalTimePairs } from '../services/reminderTime';
import { dayBefore, dueLocalTimes, startOfLocalDay, startOfMinute, wallClock } from '../services/zonedTime';

// ─────────────────────────────────────────────────────────────────────────────
// Module-level task handles — used by stopSchedulers()
// ─────────────────────────────────────────────────────────────────────────────

let dailyReminderTask: cron.ScheduledTask | null = null;
let monthlyResetTask: cron.ScheduledTask | null = null;
let morningDigestTask: cron.ScheduledTask | null = null;
let nightlyPurgeTask: cron.ScheduledTask | null = null;
let trialEndTask: cron.ScheduledTask | null = null;

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Reminder pairs due this minute: (zone, local "HH:MM"), as parallel arrays for unnest(). */
export interface DueNow {
  zones: string[];
  times: string[];
  utcHour: number;
  utcMinute: number;
}

/**
 * What is due at `now`, for both reminder queries. Reminders fire when the
 * person's own clock (users.timezone) reads their local time (ADR-0032), so
 * the local time due now is worked out once per zone in use. Times with no
 * local time yet (written while the account's zone was the "UTC" default)
 * fire at their stored UTC hour:minute, as before.
 */
export async function getDueNow(now: Date): Promise<DueNow> {
  const zonesInUse = await prisma.$queryRawUnsafe<Array<{ timezone: string }>>(
    `
    SELECT DISTINCT timezone
    FROM   users
    WHERE  notification_permission = 'granted'
      AND  notification_token IS NOT NULL
      AND  deleted_at IS NULL
    `,
  );
  const { zones, times } = dueLocalTimePairs(
    zonesInUse.map((z) => z.timezone),
    now,
  );
  return { zones, times, utcHour: now.getUTCHours(), utcMinute: now.getUTCMinutes() };
}

/**
 * Users whose daily reminder is due at `now` (their local time, or their UTC
 * time while they have no local time) AND for whom `now` is one of their
 * reminder days.
 *
 * reminder_days are the person's local days, so the day is checked per person
 * in users.timezone (isReminderDay), not in SQL against the UTC day.
 *
 * Uses $queryRawUnsafe because Prisma's type-safe query builder does not
 * support SPLIT_PART or unnest.
 */
export async function getUsersToRemind(
  now: Date,
  due: DueNow,
): Promise<
  Array<{
    id: string;
    notification_token: string;
    last_opened_at: Date | null;
    subscription_status: string;
    subscription_expires_at: Date | null;
    trial_started_at: Date | null;
  }>
> {
  const atThisTime = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      notification_token: string;
      last_opened_at: Date | null;
      subscription_status: string;
      subscription_expires_at: Date | null;
      trial_started_at: Date | null;
      timezone: string;
      reminder_days: unknown;
    }>
  >(
    `
    SELECT id, notification_token, last_opened_at, subscription_status, subscription_expires_at,
           trial_started_at, timezone, reminder_days
    FROM   users
    WHERE  notification_permission = 'granted'
      AND  notification_token IS NOT NULL
      AND  deleted_at IS NULL
      AND  (
             (reminder_local_time IS NOT NULL
              AND (timezone, reminder_local_time) IN (SELECT * FROM unnest($1::text[], $2::text[])))
          OR (reminder_local_time IS NULL
              AND SPLIT_PART(reminder_time::text, ':', 1)::int = $3
              AND SPLIT_PART(reminder_time::text, ':', 2)::int = $4)
           )
    `,
    due.zones,
    due.times,
    due.utcHour,
    due.utcMinute,
  );

  const users = atThisTime
    .filter((u) => isReminderDay(u.reminder_days, u.timezone, now))
    .map(
      ({ id, notification_token, last_opened_at, subscription_status, subscription_expires_at, trial_started_at }) => ({
        id,
        notification_token,
        last_opened_at,
        subscription_status,
        subscription_expires_at,
        trial_started_at,
      }),
    );

  console.info(
    '[reminder-cron] getUsersToRemind result count:',
    users.length,
    `(${atThisTime.length} at this time, before checking their local day)`,
  );

  return users;
}

/**
 * Pro per-category reminders (PRD §3.7.2) due at `now`: categories whose
 * reminder_override_local_time is the owner's local time now (or whose UTC
 * override time is now, while it has no local time), for users with Pro
 * access (hasProAccess: Pro, Trial, or cancelled but still inside the paid
 * period) with notifications on, on one of their reminder days (their local
 * day, as for the daily reminder). Overrides left behind by a downgrade are
 * ignored (the plan filter), not deleted, so they return on re-upgrade.
 */
export async function getCategoryRemindersDue(
  now: Date,
  due: DueNow,
): Promise<
  Array<{
    category_id: string;
    user_id: string;
    notification_token: string;
    last_opened_at: Date | null;
  }>
> {
  const atThisTime = await prisma.$queryRawUnsafe<
    Array<{
      category_id: string;
      user_id: string;
      notification_token: string;
      last_opened_at: Date | null;
      timezone: string;
      reminder_days: unknown;
    }>
  >(
    `
    SELECT c.id AS category_id, u.id AS user_id, u.notification_token, u.last_opened_at,
           u.timezone, u.reminder_days
    FROM   categories c
    JOIN   users u ON u.id = c.user_id
    WHERE  c.reminder_override_time IS NOT NULL
      AND  (
             (c.reminder_override_local_time IS NOT NULL
              AND (u.timezone, c.reminder_override_local_time) IN (SELECT * FROM unnest($1::text[], $2::text[])))
          OR (c.reminder_override_local_time IS NULL
              AND SPLIT_PART(c.reminder_override_time::text, ':', 1)::int = $3
              AND SPLIT_PART(c.reminder_override_time::text, ':', 2)::int = $4)
           )
      AND  ${proAccessSql('u')}
      AND  u.notification_permission = 'granted'
      AND  u.notification_token IS NOT NULL
      AND  u.deleted_at IS NULL
    `,
    due.zones,
    due.times,
    due.utcHour,
    due.utcMinute,
  );

  return atThisTime
    .filter((c) => isReminderDay(c.reminder_days, c.timezone, now))
    .map(({ category_id, user_id, notification_token, last_opened_at }) => ({
      category_id,
      user_id,
      notification_token,
      last_opened_at,
    }));
}

/**
 * Finds the category with the most unread saves for a user, fetches the
 * most recently saved item title in that category, then sends the push.
 *
 * Pre-condition: caller has already confirmed the user has a valid token and
 * was NOT opened within the last 2 hours.
 */
async function processUserReminder(
  userId: string,
  token: string,
  scope: ReminderScope = {},
): Promise<void> {
  // ── Category with most unread saves (shared with the in-app route) ────────
  const top = await getTopUnreadCategory(userId, scope);

  // No unread saves at all — skip silently
  if (!top) return;

  const { categoryId, unreadCount, name: categoryName, emoji: categoryEmoji } = top;

  // ── Get most recently saved item in that category ─────────────────────────
  const recentSave = await prisma.save.findFirst({
    where: {
      userId,
      categoryId: categoryId ?? null,
      status: 'unread',
      deletedAt: null,
    },
    orderBy: { savedAt: 'desc' },
    select: { title: true, thumbnailUrl: true },
  });

  const topSaveTitle = recentSave?.title ?? 'Your latest save';

  // Build args — only include thumbnailUrl when it is a non-null string
  // (exactOptionalPropertyTypes: optional properties cannot be set to undefined)
  const reminderArgs: Parameters<typeof sendDailyReminder>[0] = {
    userId,
    token,
    categoryId,
    categoryName,
    categoryEmoji,
    topSaveTitle,
    unreadCount,
  };
  if (recentSave?.thumbnailUrl) reminderArgs.thumbnailUrl = recentSave.thumbnailUrl;

  console.info(
    '[reminder-cron] Calling sendDailyReminder',
    JSON.stringify({
      userId,
      categoryId,
      categoryName,
      unreadCount,
      hasThumbnail: !!recentSave?.thumbnailUrl,
    }),
  );

  await sendDailyReminder(reminderArgs);

  console.info('[reminder-cron] sendDailyReminder completed', { userId });
}

// ─────────────────────────────────────────────────────────────────────────────
// Daily Reminder Scheduler — runs every minute
//
// PRD §3.4.1: "User sets reminder time during onboarding. Stored as UTC."
// PRD §3.4.2: "Do NOT send if user has zero unread saves OR opened Oshi within
//              2 hours before the reminder time."
//
// The cron fires every UTC minute. We find all users whose own clock
// (users.timezone) reads their reminder's local time (reminder_local_time,
// ADR-0032) and for whom today, in that zone, is a reminder day; apply the
// skip conditions; and dispatch push notifications for each eligible user.
// The local time is kept rather than the UTC time the apps send, so a 19:00
// reminder stays at 19:00 when the clocks change. A time with no local time
// yet fires at its stored UTC time, as before.
//
// Concurrency guard (isRunning flag): if a batch takes longer than 60 seconds
// (unlikely but possible under load) we skip the next tick rather than
// letting two batches overlap and double-sending.
//
// Batch processing: 10 users processed concurrently per iteration. This keeps
// memory usage predictable without blocking the event loop on large user bases.
// ─────────────────────────────────────────────────────────────────────────────

export function startDailyReminderScheduler(): void {
  let isRunning = false;

  dailyReminderTask = cron.schedule(
    '* * * * *',
    async () => {
      if (isRunning) return;
      isRunning = true;

      try {
        const now = startOfMinute(new Date());
        const currentHour = now.getUTCHours();
        const currentMinute = now.getUTCMinutes();

        console.info(
          '[reminder-cron] Tick at',
          `${String(currentHour).padStart(2, '0')}:${String(currentMinute).padStart(
            2,
            '0',
          )} UTC (times and days checked in each user's time zone)`,
        );

        const due = await getDueNow(now);
        const [dailyDue, categoryDue] = await Promise.all([
          getUsersToRemind(now, due),
          getCategoryRemindersDue(now, due),
        ]);

        // One job per push. Pro users' daily reminder skips categories that
        // have their own time; each per-category reminder covers just that
        // category. Both go through the same skip rules below.
        const usersToRemind: Array<{
          id: string;
          notification_token: string;
          last_opened_at: Date | null;
          scope: ReminderScope;
        }> = [
          ...dailyDue.map((u) => ({
            id: u.id,
            notification_token: u.notification_token,
            last_opened_at: u.last_opened_at,
            scope: {
              excludeOverridden: hasProAccess({
                subscriptionStatus: u.subscription_status,
                subscriptionExpiresAt: u.subscription_expires_at,
                trialStartedAt: u.trial_started_at,
              }),
            },
          })),
          ...categoryDue.map((c) => ({
            id: c.user_id,
            notification_token: c.notification_token,
            last_opened_at: c.last_opened_at,
            scope: { onlyCategoryId: c.category_id },
          })),
        ];

        if (usersToRemind.length === 0) {
          console.info('[reminder-cron] No users to remind for this minute.');
          return;
        }

        console.info(
          `[reminder-cron] ${usersToRemind.length} user(s) to remind at ` +
            `${String(currentHour).padStart(2, '0')}:${String(currentMinute).padStart(2, '0')} UTC`,
        );

        // Process in batches of 10 to limit concurrent DB + HTTP calls
        const BATCH_SIZE = 10;

        for (let i = 0; i < usersToRemind.length; i += BATCH_SIZE) {
          const batch = usersToRemind.slice(i, i + BATCH_SIZE);

          await Promise.allSettled(
            batch.map(async (user) => {
              try {
                // PRD §3.4.2: skip if user opened the app within the last 2 hours
                if (user.last_opened_at !== null) {
                  const twoHoursAgoMs = Date.now() - 2 * 60 * 60 * 1000;
                  if (user.last_opened_at.getTime() > twoHoursAgoMs) {
                    console.info(
                      '[reminder-cron] Skipping user due to recent activity',
                      JSON.stringify({ userId: user.id, last_opened_at: user.last_opened_at }),
                    );
                    return; // User is actively using the app
                  }
                }

                console.info(
                  '[reminder-cron] Processing user reminder',
                  JSON.stringify({ userId: user.id }),
                );

                await processUserReminder(user.id, user.notification_token, user.scope);
              } catch (err) {
                console.error(
                  `[reminder-cron] Error processing user ${user.id}:`,
                  err,
                );
                Sentry.captureException(err, { extra: { userId: user.id } });
              }
            }),
          );
        }
      } catch (err) {
        console.error('[reminder-cron] Scheduler error:', err);
        Sentry.captureException(err);
      } finally {
        isRunning = false;
      }
    },
    { timezone: 'UTC' },
  );

  console.info('[scheduler] Daily reminder cron started (every minute, UTC)');
}

// ─────────────────────────────────────────────────────────────────────────────
// Monthly Save Count Reset — runs at 00:00 UTC on the 1st of each month
//
// PRD §8.1: "20 saves/month limit for free users — reset on 1st of each month."
// Resets users.items_saved_this_month = 0 for all non-deleted users so they
// start each month with a fresh allowance.
// ─────────────────────────────────────────────────────────────────────────────

export function startMonthlySaveCountReset(): void {
  monthlyResetTask = cron.schedule(
    '0 0 1 * *',
    async () => {
      console.info('[monthly-reset] Resetting items_saved_this_month for all users');
      try {
        const result = await prisma.user.updateMany({
          where: { deletedAt: null },
          data: { itemsSavedThisMonth: 0 },
        });
        console.info(`[monthly-reset] Reset complete — ${result.count} users updated`);
      } catch (err) {
        console.error('[monthly-reset] Error:', err);
        Sentry.captureException(err);
      }
    },
    { timezone: 'UTC' },
  );

  console.info('[scheduler] Monthly save count reset cron started (1st of month, 00:00 UTC)');
}

// ─────────────────────────────────────────────────────────────────────────────
// Morning Digest — Pro feature, 8 AM in each user's own timezone (PRD §3.7.2)
//
// Runs every minute (timezones with :30/:45 offsets, e.g. India, never hit
// 08:00 on an hourly UTC tick) and sends to users with Pro access
// (hasProAccess — cancelled Pro counts until it expires) who turned the
// digest on and whose local clock reads 08:00. "Yesterday" is the user's
// local calendar day, from its real local midnight to today's: on the day the
// clocks change that is 23 or 25 hours, and midnight was 7 or 9 hours before
// 08:00, not 8. It goes every day: reminder days don't apply. Users who saved
// nothing yesterday get no push.
// ─────────────────────────────────────────────────────────────────────────────

const DIGEST_LOCAL_TIME = '08:00';

/** Yesterday in `timeZone`, as of `now`: [its local midnight, today's local midnight). */
export function localYesterday(timeZone: string, now: Date): { start: Date; end: Date } {
  const today = wallClock(timeZone, now).date;
  return { start: startOfLocalDay(timeZone, dayBefore(today)), end: startOfLocalDay(timeZone, today) };
}

async function processMorningDigest(
  user: { id: string; token: string },
  yesterday: { start: Date; end: Date },
): Promise<void> {
  const savedYesterday = { userId: user.id, deletedAt: null, savedAt: { gte: yesterday.start, lt: yesterday.end } };

  const [count, top] = await Promise.all([
    prisma.save.count({ where: savedYesterday }),
    prisma.save.findFirst({
      where: { ...savedYesterday, title: { not: null } },
      orderBy: { savedAt: 'desc' },
      select: { title: true },
    }),
  ]);
  if (count === 0) return;

  await sendMorningDigest({
    userId: user.id,
    token: user.token,
    savedYesterday: count,
    topSaveTitle: top?.title ?? null,
  });
}

export function startMorningDigestScheduler(): void {
  let isRunning = false;

  morningDigestTask = cron.schedule(
    '* * * * *',
    async () => {
      if (isRunning) return;
      isRunning = true;
      try {
        const now = startOfMinute(new Date());

        const candidates = await prisma.user.findMany({
          where: {
            morningDigest: true,
            notificationToken: { not: null },
            deletedAt: null,
            AND: [proAccessWhere(now)],
          },
          select: { id: true, timezone: true, notificationToken: true },
        });

        // Per zone, once: whether 08:00 is due there now, and yesterday's bounds
        const yesterdayByZone = new Map<string, { start: Date; end: Date } | null>();
        const due = candidates.flatMap((u) => {
          if (u.notificationToken === null) return [];
          if (!yesterdayByZone.has(u.timezone)) {
            const isDue = dueLocalTimes(u.timezone, now).includes(DIGEST_LOCAL_TIME);
            yesterdayByZone.set(u.timezone, isDue ? localYesterday(u.timezone, now) : null);
          }
          const yesterday = yesterdayByZone.get(u.timezone);
          return yesterday ? [{ user: { id: u.id, token: u.notificationToken }, yesterday }] : [];
        });
        if (due.length === 0) return;

        console.info(`[digest-cron] Sending morning digest to ${due.length} user(s)`);

        const BATCH_SIZE = 10;
        for (let i = 0; i < due.length; i += BATCH_SIZE) {
          const results = await Promise.allSettled(
            due.slice(i, i + BATCH_SIZE).map((d) => processMorningDigest(d.user, d.yesterday)),
          );
          for (const r of results) {
            if (r.status === 'rejected') Sentry.captureException(r.reason);
          }
        }
      } catch (err) {
        console.error('[digest-cron] Error:', err);
        Sentry.captureException(err);
      } finally {
        isRunning = false;
      }
    },
    { timezone: 'UTC' },
  );

  console.info('[scheduler] Morning digest cron started (every minute, 08:00 user-local)');
}

// ─────────────────────────────────────────────────────────────────────────────
// Nightly purge — 03:00 UTC (after the 02:00 dead-link check)
//
// Permanently removes saves soft-deleted > 7 days ago and users soft-deleted
// > 30 days ago (PRD §3.7.5). See services/purgeService.ts.
// ─────────────────────────────────────────────────────────────────────────────

export function startNightlyPurge(): void {
  nightlyPurgeTask = cron.schedule(
    '0 3 * * *',
    async () => {
      try {
        const savesPurged = await purgeDeletedSaves();
        const { purged, failed } = await purgeDeletedUsers();
        console.info(
          `[purge] Removed ${savesPurged} save(s) and ${purged} user(s)` +
            (failed > 0 ? ` (${failed} user purge(s) failed — retried next run)` : ''),
        );
      } catch (err) {
        console.error('[purge] Error:', err);
        Sentry.captureException(err);
      }
    },
    { timezone: 'UTC' },
  );

  console.info('[scheduler] Nightly purge cron started (03:00 UTC)');
}

// ─────────────────────────────────────────────────────────────────────────────
// Trial end — every minute
//
// Accounts whose 7-day Trial (or store trial) is over move to 'free'
// (services/trial.ts). Pro already stopped at the Trial's end (planAccess.ts
// reads the dates); this makes the stored plan say Free, and Live Sync shows
// it in both apps within seconds. A run missed while the server was down is
// caught up on the next one: it takes every Trial that's over, not just this
// minute's.
// ─────────────────────────────────────────────────────────────────────────────

export function startTrialEndScheduler(): void {
  trialEndTask = cron.schedule(
    '* * * * *',
    async () => {
      try {
        const moved = await endFinishedTrials();
        if (moved > 0) console.info(`[trial-end] Moved ${moved} account(s) to the Free plan`);
      } catch (err) {
        console.error('[trial-end] Error:', err);
        Sentry.captureException(err);
      }
    },
    { timezone: 'UTC' },
  );

  console.info('[scheduler] Trial end cron started (every minute)');
}

// ─────────────────────────────────────────────────────────────────────────────
// Stop all cron tasks — called during graceful shutdown
// ─────────────────────────────────────────────────────────────────────────────

export function stopSchedulers(): void {
  dailyReminderTask?.stop();
  monthlyResetTask?.stop();
  morningDigestTask?.stop();
  nightlyPurgeTask?.stop();
  trialEndTask?.stop();
  console.info('[scheduler] All cron tasks stopped');
}
