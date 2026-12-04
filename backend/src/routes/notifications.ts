import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { Errors } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import {
  getTopUnreadCategory,
  isReminderDay,
  slugifyCategoryName,
} from '../services/notificationService';
import {
  apiReminderTime,
  isReminderDueAt,
  parseUtcMinutes,
  reminderTimeToStore,
  type StoredReminderTime,
} from '../services/reminderTime';
import { startOfMinute } from '../services/zonedTime';

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Returns true if the user's reminder fell due within the last
 * `windowMinutes` minutes, on one of their reminder days: the same rules as
 * the cron (isReminderDueAt for the time, in their own time zone; isReminderDay
 * for the day, at the minute it fell due), so a reminder just before local
 * midnight still counts a minute after it.
 */
function isReminderWithinWindow(
  reminder: StoredReminderTime,
  reminderDays: unknown,
  timeZone: string,
  windowMinutes: number,
  now: Date = new Date(),
): boolean {
  const thisMinute = startOfMinute(now);
  for (let minutesAgo = 0; minutesAgo <= windowMinutes; minutesAgo++) {
    const at = new Date(thisMinute.getTime() - minutesAgo * 60 * 1000);
    if (isReminderDueAt(reminder, timeZone, at)) return isReminderDay(reminderDays, timeZone, at);
  }
  return false;
}

const router = Router();
router.use(requireAuth);

// ─────────────────────────────────────────────────────────────────────────────
// Zod schemas
// ─────────────────────────────────────────────────────────────────────────────

const PostTokenSchema = z.object({
  expo_push_token: z
    .string()
    .min(1)
    .regex(
      /^ExponentPushToken\[.+\]$/,
      'expo_push_token must be in format ExponentPushToken[...]',
    ),
});

// TIMETZ format validation: "HH:MM:SS+HH" or "HH:MM:SS+HH:MM"
// Examples: "19:00:00+00", "07:30:00+05:30"
const timetzRegex = /^\d{2}:\d{2}:\d{2}[+-]\d{2}(:\d{2})?$/;

const PatchSettingsSchema = z.object({
  reminder_time: z
    .string()
    .regex(timetzRegex, 'reminder_time must be in format HH:MM:SS+HH (e.g. "19:00:00+00")')
    .refine((t) => parseUtcMinutes(t) !== null, 'reminder_time must be a real time of day')
    .optional(),
  reminder_days: z
    .array(z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']))
    .min(1, 'At least one reminder day is required')
    .optional(),
  /** Pro-only (PRD §3.7.2) — enabling it as a free user is rejected */
  morning_digest: z.boolean().optional(),
});

const PostLogOpenSchema = z.object({
  notification_log_id: z.string().uuid('notification_log_id must be a valid UUID'),
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /notifications/token
//
// Saves the user's Expo push token.
// Sets notification_permission = 'granted' — the client only calls this
// after the OS permission has been granted and a token issued (PRD §3.4.2).
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/token',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = PostTokenSchema.safeParse(req.body);
      if (!parsed.success) {
        next(Errors.validation(parsed.error.flatten()));
        return;
      }

      await prisma.user.update({
        where: { id: req.userId },
        data: {
          notificationToken: parsed.data.expo_push_token,
          notificationPermission: 'granted',
        },
      });

      res.json({ registered: true });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /notifications/settings
//
// Updates the user's daily reminder schedule (PRD §3.4.1).
// Both fields are optional — send only what has changed.
//
// reminder_time: UTC "HH:MM:SS+00", as the apps convert the picked local time
//   with today's offset. Stored as UTC (normalised to "+00") together with the
//   local time it stands for in users.timezone (reminder_local_time,
//   ADR-0032), which is what fires, so it keeps its local time when the clocks
//   change. Returned re-derived from that local time with today's offset.
// reminder_days: JSONB array e.g. ["mon","tue","wed","thu","fri","sat","sun"],
//   the person's local days: reminders check them in users.timezone.
// ─────────────────────────────────────────────────────────────────────────────
router.patch(
  '/settings',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = PatchSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        const flattened = parsed.error.flatten();
        console.error('[notifications] PATCH /settings validation failed', {
          requestBody: req.body,
          zodFlattened: flattened,
          zodIssues: parsed.error.issues,
        });
        next(Errors.validation(flattened));
        return;
      }

      const { reminder_time, reminder_days, morning_digest } = parsed.data;

      if (reminder_time !== undefined) {
        console.log('[notifications] PATCH /settings received reminder_time:', reminder_time);
      }

      if (reminder_time === undefined && reminder_days === undefined && morning_digest === undefined) {
        next(
          Errors.validation({
            _errors: ['At least one of reminder_time, reminder_days or morning_digest must be provided.'],
          }),
        );
        return;
      }

      const user = await prisma.user.findUnique({
        where: { id: req.userId },
        select: { subscriptionStatus: true, timezone: true },
      });
      if (!user) {
        next(Errors.notFound('User'));
        return;
      }

      if (morning_digest === true) {
        const isPro = user.subscriptionStatus === 'pro' || user.subscriptionStatus === 'trial';
        if (!isPro) {
          next(Errors.forbidden('Morning Digest is an Oshi Pro feature.'));
          return;
        }
      }

      const data: {
        reminderTime?: string;
        reminderLocalTime?: string | null;
        reminderDays?: string[];
        morningDigest?: boolean;
      } = {};
      if (reminder_time !== undefined) {
        // Validated above, so it parses
        const stored = reminderTimeToStore(reminder_time, user.timezone);
        if (stored) {
          data.reminderTime = stored.utc;
          data.reminderLocalTime = stored.local;
        }
      }
      if (reminder_days !== undefined) data.reminderDays = reminder_days;
      if (morning_digest !== undefined) data.morningDigest = morning_digest;

      const updated = await prisma.user.update({
        where: { id: req.userId },
        data,
        select: {
          reminderTime: true,
          reminderLocalTime: true,
          reminderDays: true,
          morningDigest: true,
          timezone: true,
        },
      });

      if (data.reminderTime !== undefined) {
        console.log('[notifications] Saved reminder_time to database:', {
          reminder_time: updated.reminderTime,
          reminder_local_time: updated.reminderLocalTime,
          timezone: updated.timezone,
        });
      }

      res.json({
        reminder_time: apiReminderTime(
          { utc: updated.reminderTime, local: updated.reminderLocalTime },
          updated.timezone,
        ),
        reminder_days: updated.reminderDays,
        morning_digest: updated.morningDigest,
      });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /notifications/log-open
//
// Marks a notification as opened by the user.
// Called when the user taps a push notification and the app opens (PRD §1.3).
// Sets opened = true, opened_at = NOW() on the notification_logs row.
//
// Used by the smart sort algorithm as a signal that the user engaged with
// a notification for a specific category (PRD §3.2.2 notification context).
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/log-open',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = PostLogOpenSchema.safeParse(req.body);
      if (!parsed.success) {
        next(Errors.validation(parsed.error.flatten()));
        return;
      }

      const { notification_log_id } = parsed.data;

      // Verify the log entry exists and belongs to this user before updating
      const log = await prisma.notificationLog.findFirst({
        where: { id: notification_log_id, userId: req.userId },
        select: { id: true, opened: true },
      });

      if (!log) {
        next(Errors.notFound('NotificationLog'));
        return;
      }

      // Idempotent — silently succeed if already marked opened
      if (!log.opened) {
        await prisma.notificationLog.update({
          where: { id: notification_log_id },
          data: {
            opened: true,
            openedAt: new Date(),
          },
        });
      }

      res.json({ recorded: true });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /notifications/pending
//
// Polled by the app when it comes to the foreground (PRD §3.4.2).
// If the user's reminder fired within the last 5 minutes AND they have unread
// saves → return in-app toast data so the app can show the banner without
// firing an OS-level notification.
//
// Why 5 minutes: the cron fires at the exact reminder minute. On average the
// app polls within seconds of foregrounding; 5 minutes gives headroom for
// slow network / clock drift without triggering stale toasts.
//
// If the user opened via a push notification tap they navigate via deep link
// and do NOT poll this endpoint — so the mere fact the endpoint is called
// implies the app was already in the foreground when the reminder fired.
// ─────────────────────────────────────────────────────────────────────────────
router.get(
  '/pending',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId;

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          reminderTime: true,
          reminderLocalTime: true,
          reminderDays: true,
          timezone: true,
        },
      });

      if (!user) {
        next(Errors.notFound('User'));
        return;
      }

      // Check whether the reminder window is active right now
      const reminder = { utc: user.reminderTime, local: user.reminderLocalTime };
      if (!isReminderWithinWindow(reminder, user.reminderDays, user.timezone, 5)) {
        res.json({ showInAppToast: false });
        return;
      }

      // ── Category with most unread saves (shared with the daily cron) ──────
      const top = await getTopUnreadCategory(userId);
      if (!top) {
        res.json({ showInAppToast: false });
        return;
      }

      const categorySlug = slugifyCategoryName(top.name);

      res.json({
        showInAppToast: true,
        category: top.name,
        category_slug: categorySlug,
        emoji: top.emoji,
        unread_count: top.unreadCount,
        /** "Your Business picks are ready 💼" — app renders this as the toast title */
        message: `Your ${top.name} picks are ready ${top.emoji}`,
        deep_link: `oshi://library/${categorySlug}`,
      });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
