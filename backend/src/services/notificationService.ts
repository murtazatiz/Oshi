import axios from 'axios';
import { prisma } from '../lib/prisma';
import { trackServerEvent } from './analytics';
import { localDate } from './streakService';

// ─────────────────────────────────────────────────────────────────────────────
// Expo Push API — PRD §5.1 ("Push Notifications: Expo Push Notifications")
//
// Expo wraps APNs (iOS) and FCM (Android) behind a single unified REST API.
// No SDK required on the server — plain HTTPS POST to the endpoint below.
// Reference: https://docs.expo.dev/push-notifications/sending-notifications/
// ─────────────────────────────────────────────────────────────────────────────

const EXPO_PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send';

// ─────────────────────────────────────────────────────────────────────────────
// Shared reminder helpers — this module owns the "which category do we nudge
// about" semantics. The daily-reminder cron and the in-app reminder route
// previously each carried their own copy of the day-name table, the slug
// formula, and the top-unread-category query.
// ─────────────────────────────────────────────────────────────────────────────

/** Day names as stored in users.reminder_days, Sunday first (the order Date#getUTCDay() counts in). */
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

/** The reminder_days name of the day it is at `at` in an IANA time zone (UTC for an unknown zone). */
export function localDayName(timeZone: string, at: Date): string {
  const weekday = new Date(`${localDate(timeZone, at)}T00:00:00Z`).getUTCDay();
  return DAY_NAMES[weekday] as string;
}

/**
 * Whether `at` falls on one of the person's reminder days, judged in their own
 * time zone (users.timezone). Both apps send the days as the person chose them,
 * in local time, and reminders fire at a local time in that zone (ADR-0032),
 * so the UTC day is wrong whenever local midnight falls between the two: in
 * India a Monday 01:00 reminder runs at 19:30 UTC on Sunday, and must count as
 * Monday.
 */
export function isReminderDay(reminderDays: unknown, timeZone: string, at: Date): boolean {
  if (!Array.isArray(reminderDays)) return false;
  return (reminderDays as unknown[]).includes(localDayName(timeZone, at));
}

/** category_slug per PRD §4: lowercase, hyphens replacing spaces. */
export function slugifyCategoryName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '-');
}

export interface TopUnreadCategory {
  categoryId: string | null;
  name: string;
  emoji: string;
  unreadCount: number;
}

/**
 * The category with the most unread saves for a user, with display info
 * resolved ("Other"/📌 when the top saves are uncategorised).
 * Returns null when the user has no unread saves at all.
 */
export interface ReminderScope {
  /** Only consider this category (a Pro per-category reminder) */
  onlyCategoryId?: string;
  /**
   * Skip categories that have their own reminder time (Pro users' daily
   * reminder) so a category isn't nudged twice a day.
   */
  excludeOverridden?: boolean;
}

export async function getTopUnreadCategory(
  userId: string,
  scope: ReminderScope = {},
): Promise<TopUnreadCategory | null> {
  const categoryUnreadCounts = await prisma.save.groupBy({
    by: ['categoryId'],
    where: {
      userId,
      status: 'unread',
      deletedAt: null,
      ...(scope.onlyCategoryId !== undefined ? { categoryId: scope.onlyCategoryId } : {}),
      ...(scope.excludeOverridden === true
        ? { OR: [{ categoryId: null }, { category: { reminderOverrideTime: null } }] }
        : {}),
    },
    _count: { id: true },
    orderBy: { _count: { id: 'desc' } },
    take: 1,
  });

  const topEntry = categoryUnreadCounts[0];
  if (!topEntry || topEntry._count.id === 0) return null;

  let name = 'Other';
  let emoji = '📌';
  if (topEntry.categoryId !== null) {
    const cat = await prisma.category.findUnique({
      where: { id: topEntry.categoryId },
      select: { name: true, emoji: true },
    });
    if (cat) {
      name = cat.name;
      emoji = cat.emoji;
    }
  }

  return {
    categoryId: topEntry.categoryId,
    name,
    emoji,
    unreadCount: topEntry._count.id,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  data?: Record<string, string>;
  sound?: 'default' | null;
  /** Rich notification thumbnail — iOS 15+, Android 8+ (PRD §3.4.1) */
  richContent?: { image?: string };
  channelId?: string;
}

interface ExpoPushTicket {
  status: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: { error?: string };
}

export interface NotificationPayload {
  /** ExponentPushToken[xxx...] */
  token: string;
  title: string;
  body: string;
  /** Deep link URL attached as data.url — read by the app on notification tap */
  deepLinkUrl?: string;
  /** Optional thumbnail for rich notifications (PRD §3.4.1) */
  thumbnailUrl?: string;
  /** notification_logs row id; the app echoes it to POST /notifications/log-open on tap */
  notificationLogId?: string;
  notificationType?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Core primitives
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sends a single push notification via the Expo Push API.
 *
 * Returns true if Expo accepted the message (ticket status = 'ok').
 * Does NOT throw — callers can decide whether to log, retry, or ignore failures.
 *
 * Delivery failures (invalid token, device offline, APNs/FCM refusal) are
 * separate from HTTP-level failures and are tracked by Expo's push receipt API.
 * For an MVP this level of receipt polling is omitted; Expo retries internally
 * for a short window.
 */
export async function sendPushNotification(
  payload: NotificationPayload,
): Promise<boolean> {
  const message: ExpoPushMessage = {
    to: payload.token,
    title: payload.title,
    body: payload.body,
    sound: 'default',
  };

  const data: Record<string, string> = {};
  if (payload.deepLinkUrl) data.url = payload.deepLinkUrl;
  if (payload.notificationLogId) data.notification_log_id = payload.notificationLogId;
  if (payload.notificationType) data.notification_type = payload.notificationType;
  if (Object.keys(data).length > 0) message.data = data;

  if (payload.thumbnailUrl) {
    message.richContent = { image: payload.thumbnailUrl };
  }

  try {
    console.info('[notificationService] Sending push via Expo', {
      to: payload.token,
      hasThumbnail: !!payload.thumbnailUrl,
      hasDeepLink: !!payload.deepLinkUrl,
    });

    const response = await axios.post<{ data: ExpoPushTicket[] }>(
      EXPO_PUSH_ENDPOINT,
      [message],
      {
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        timeout: 10_000,
      },
    );

    const ticket = response.data.data[0];

    if (!ticket || ticket.status === 'error') {
      console.warn('[notificationService] Push ticket error:', ticket);
      return false;
    }

    console.info('[notificationService] Push accepted by Expo', ticket);

    return true;
  } catch (err) {
    console.warn(
      '[notificationService] Expo Push API error:',
      (err as Error).message,
    );
    return false;
  }
}

/**
 * Persists a notification_logs row.
 * Returns the new log entry's id (used by log-open tracking).
 */
export async function logNotification(opts: {
  userId: string;
  notificationType: string;
  categoryId?: string | null;
  itemCount?: number | null;
}): Promise<string> {
  const data: {
    userId: string;
    notificationType: string;
    categoryId?: string;
    itemCount?: number;
  } = {
    userId: opts.userId,
    notificationType: opts.notificationType,
  };

  if (opts.categoryId) data.categoryId = opts.categoryId;
  if (opts.itemCount !== null && opts.itemCount !== undefined)
    data.itemCount = opts.itemCount;

  const log = await prisma.notificationLog.create({
    data,
    select: { id: true },
  });

  return log.id;
}

/**
 * Send a push and record it in notification_logs. The log row is written
 * first so the push can carry its id: when the user taps the notification,
 * the app sends that id to POST /notifications/log-open (PRD §3.4 open
 * tracking). If Expo rejects the push, the row is removed again so open
 * rates only count delivered pushes.
 */
async function sendLoggedPush(
  payload: NotificationPayload,
  log: Parameters<typeof logNotification>[0],
): Promise<void> {
  const logId = await logNotification(log);
  const sent = await sendPushNotification({
    ...payload,
    notificationLogId: logId,
    notificationType: log.notificationType,
  });
  if (!sent) {
    await prisma.notificationLog.delete({ where: { id: logId } }).catch(() => {
      // Already gone — nothing to clean up
    });
    return;
  }
  void trackServerEvent(log.userId, 'notification_sent', { notification_type: log.notificationType });
}

// ─────────────────────────────────────────────────────────────────────────────
// Domain-specific senders
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Composes and sends the daily reminder push notification (PRD §3.4.1).
 *
 * Title: "Your [Category] picks are ready [emoji]"
 * Body:  "[Most recent title] — and N more [Category] saves."
 *        OR just "[Most recent title]" if unread count = 1.
 * Deep link: oshi://library/[category-slug]
 */
export async function sendDailyReminder(opts: {
  userId: string;
  token: string;
  categoryId: string | null;
  categoryName: string;
  categoryEmoji: string;
  topSaveTitle: string;
  unreadCount: number;
  thumbnailUrl?: string | null;
}): Promise<void> {
  const { userId, token, categoryName, categoryEmoji, topSaveTitle, unreadCount } = opts;

  const title = `Your ${categoryName} picks are ready ${categoryEmoji}`;
  const othersCount = unreadCount - 1;
  const body =
    othersCount > 0
      ? `${topSaveTitle} — and ${othersCount} more ${categoryName} save${othersCount === 1 ? '' : 's'}.`
      : topSaveTitle;

  const categorySlug = slugifyCategoryName(categoryName);

  // Build push payload — only include thumbnailUrl when it's a non-null string
  // (exactOptionalPropertyTypes: optional properties cannot be set to undefined)
  const pushPayload: NotificationPayload = {
    token,
    title,
    body,
    deepLinkUrl: `oshi://library/${categorySlug}`,
  };
  if (opts.thumbnailUrl) pushPayload.thumbnailUrl = opts.thumbnailUrl;

  await sendLoggedPush(pushPayload, {
    userId,
    notificationType: 'daily_reminder',
    categoryId: opts.categoryId,
    itemCount: unreadCount,
  });
}

/**
 * Composes and sends the Pro Morning Digest push (PRD §3.7.2): a brief
 * summary of what the user saved yesterday, at 8 AM in their timezone.
 * Callers skip users who saved nothing — an empty digest is never sent.
 */
export async function sendMorningDigest(opts: {
  userId: string;
  token: string;
  savedYesterday: number;
  topSaveTitle: string | null;
}): Promise<void> {
  const { userId, token, savedYesterday, topSaveTitle } = opts;

  const body =
    topSaveTitle === null
      ? `You saved ${savedYesterday} item${savedYesterday === 1 ? '' : 's'} yesterday.`
      : savedYesterday === 1
        ? `Yesterday you saved "${topSaveTitle}".`
        : `Yesterday you saved ${savedYesterday} items — including "${topSaveTitle}".`;

  await sendLoggedPush(
    { token, title: 'Your morning digest ☀️', body, deepLinkUrl: 'oshi://library' },
    { userId, notificationType: 'morning_digest', itemCount: savedYesterday },
  );
}

/**
 * Sends the trial expiry warning push (24 h before trial ends — PRD §3.4.3).
 * "Your Oshi Pro trial ends tomorrow. Keep unlimited saves and smart reminders."
 */
export async function sendTrialExpiryWarning(opts: {
  userId: string;
  token: string;
}): Promise<void> {
  await sendLoggedPush(
    {
      token: opts.token,
      title: 'Your Oshi Pro trial ends tomorrow',
      body: 'Keep unlimited saves and smart reminders.',
      deepLinkUrl: 'oshi://settings/subscription',
    },
    { userId: opts.userId, notificationType: 'trial_expiry_warning' },
  );
}

/**
 * Handles trial expiry day (PRD §3.4.3).
 *
 * Two effects:
 *  1. Sets users.trial_expiry_banner_due = true — the in-app banner is shown
 *     the next time the app calls GET /users/me (regardless of push delivery).
 *  2. Sends a push notification so the user is alerted even when the app is
 *     in the background.
 */
export async function sendTrialExpiryDay(opts: {
  userId: string;
  token: string;
}): Promise<void> {
  // Set the banner flag unconditionally — push may not be delivered
  await prisma.user.update({
    where: { id: opts.userId },
    data: { trialExpiryBannerDue: true },
  });

  await sendLoggedPush(
    {
      token: opts.token,
      title: 'Your Oshi Pro trial ends today',
      body: 'Upgrade to keep unlimited saves and smart reminders.',
      deepLinkUrl: 'oshi://settings/subscription',
    },
    { userId: opts.userId, notificationType: 'trial_expiry_day' },
  );
}
