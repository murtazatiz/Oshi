import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { supabaseAdmin } from '../middleware/auth';
import { AppError, Errors } from '../middleware/errorHandler';
import { purgeDate } from '../services/purgeService';
import { hasProAccess, trialEndsAt } from '../services/planAccess';
import { accountFromAuthUser, provisionUser } from '../services/userProvisioning';
import { displayedStreak, isValidTimeZone } from '../services/streakService';
import { anchorOnTimeZoneChange, apiReminderTime } from '../services/reminderTime';
import { prisma } from '../lib/prisma';

const router = Router();
router.use(requireAuth);

// ─────────────────────────────────────────────────────────────────────────────
// Avatar upload — multer with memory storage
//
// PRD §3.7.1: "compress to max 500KB (expo-image-manipulator on client)"
// The 500KB limit is enforced at client side before upload. The backend
// accepts up to 600KB to allow for minor encoding overhead.
// ─────────────────────────────────────────────────────────────────────────────

const AVATAR_MAX_BYTES = 600 * 1024; // 600 KB
const AVATAR_BUCKET = 'avatars';
const SIGNED_URL_TTL_SECONDS = 365 * 24 * 3600; // 1 year

const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: AVATAR_MAX_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype === 'image/jpeg' || file.mimetype === 'image/png') {
      cb(null, true);
    } else {
      cb(new Error('Only JPEG and PNG images are accepted.'));
    }
  },
}).single('avatar');

// ─────────────────────────────────────────────────────────────────────────────
// Zod schemas
// ─────────────────────────────────────────────────────────────────────────────

const PatchMeSchema = z.object({
  display_name: z.string().min(1).max(100).optional(),
  timezone: z
    .string()
    .min(1)
    .max(100)
    .refine(isValidTimeZone, 'timezone must be an IANA time zone, e.g. "Asia/Kolkata"')
    .optional(),
  notification_permission: z.enum(['not_asked', 'granted', 'denied']).optional(),
  /**
   * Updated by the app on every foreground event (PRD §3.4.2).
   * Backend uses this to decide whether to skip sending a push notification
   * when the user opened the app within 2 hours of their reminder time.
   */
  last_opened_at: z.string().datetime({ message: 'last_opened_at must be an ISO 8601 datetime string' }).optional(),
  /**
   * Set to true by the app after showing the day-3 notification re-request
   * modal (PRD §3.4.2) — prevents the modal from appearing again.
   */
  notification_reask_shown: z.boolean().optional(),
  /** Mirrors the app's analytics opt-out so server-side events respect it */
  analytics_opt_out: z.boolean().optional(),
});

// ─────────────────────────────────────────────────────────────────────────────
// Response formatter — maps Prisma user → API contract shape
// ─────────────────────────────────────────────────────────────────────────────

function formatUser(user: {
  id: string;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  subscriptionStatus: string;
  subscriptionExpiresAt: Date | null;
  streakCount: number;
  streakLastEngagedDate: Date | null;
  timezone: string;
  itemsSavedThisMonth: number;
  notificationPermission: string;
  notificationToken: string | null;
  reminderTime: string;
  reminderLocalTime: string | null;
  reminderDays: unknown;
  morningDigest: boolean;
  trialStartedAt: Date | null;
  analyticsOptOut: boolean;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: user.id,
    email: user.email,
    subscription_status: user.subscriptionStatus,
    // Lapsed streaks read as 0 without a nightly job (ADR-0029)
    streak_count: displayedStreak(user),
    timezone: user.timezone,
    items_saved_this_month: user.itemsSavedThisMonth,
    notification_permission: user.notificationPermission,
    // Whether a phone ever registered for pushes. The token itself never leaves
    // the server. A phone signing in to an account without one shows the
    // share-sheet and notification steps (#12).
    has_push_token: user.notificationToken !== null,
    // UTC with today's offset for the local time that fires (ADR-0032), so
    // the apps' own today's-offset conversion shows the time that was picked
    reminder_time: apiReminderTime({ utc: user.reminderTime, local: user.reminderLocalTime }, user.timezone),
    reminder_days: user.reminderDays,
    morning_digest: user.morningDigest,
    // The web app's Privacy switch reads it (#18, ADR-0024).
    analytics_opt_out: user.analyticsOptOut,
  };

  if (user.displayName !== null) out.display_name = user.displayName;
  if (user.avatarUrl !== null) out.avatar_url = user.avatarUrl;
  if (user.subscriptionExpiresAt !== null)
    out.subscription_expires_at = user.subscriptionExpiresAt.toISOString();
  if (user.trialStartedAt !== null)
    out.trial_started_at = user.trialStartedAt.toISOString();

  return out;
}

// Used by PATCH /users/me response (base fields only)
const userSelect = {
  id: true,
  email: true,
  displayName: true,
  avatarUrl: true,
  subscriptionStatus: true,
  subscriptionExpiresAt: true,
  streakCount: true,
  streakLastEngagedDate: true,
  timezone: true,
  itemsSavedThisMonth: true,
  notificationPermission: true,
  notificationToken: true,
  reminderTime: true,
  reminderLocalTime: true,
  reminderDays: true,
  morningDigest: true,
  trialStartedAt: true,
  analyticsOptOut: true,
} as const;

// Extended select for GET /users/me — includes fields needed for computed flags
const getMeSelect = {
  ...userSelect,
  createdAt: true,
  deletedAt: true,
  notificationReaskShown: true,
  trialExpiryBannerDue: true,
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// GET /users/me — full profile + subscription status + computed flags
//
// Computed flags returned alongside the standard user fields:
//
//   notification_reask_due (PRD §3.4.2):
//     true when ALL of:
//       - notification_permission = 'denied'
//       - notification_reask_shown = false  (modal not yet shown)
//       - created_at < NOW() - 3 days       (at least 3 days old)
//       - saves count >= 3                  (user has enough content to care)
//     App renders the contextual "Enable Reminders" modal on seeing this flag.
//     After showing the modal: PATCH /users/me { notification_reask_shown: true }
//
//   trial_expiry_banner_due (PRD §3.4.3):
//     Set to true by the trial_expiry_day BullMQ job, and returned only on
//     the day the Trial ended (its first 24 hours) while the account has no
//     Pro, so it neither lingers for weeks nor shows after buying Pro.
//     App renders the "Your Pro trial ends today — Upgrade Now" top banner.
//
//   upsell_banner_due (PRD §8.3 "Day 5 soft upsell banner"):
//     true for accounts still inside their Trial whose account is ≥ 5 days
//     old — a conversion nudge in the last days of the 7-day trial. (Every
//     signup starts on a trial, so "free users" in §8.3 can only mean
//     not-yet-paying users; the post-trial free state has its own banner
//     below.) The app snoozes it.
//
//   downgrade_banner_due (PRD §3.7.4):
//     true on the free plan — after a trial ends or a subscription expires
//     (hasProAccess false: 'free', or 'cancelled' past subscription_expires_at
//     before the EXPIRATION webhook lands). Never while a cancelled Pro is
//     still inside its paid period.
//     App renders "You're on the free plan — some features are limited",
//     dismissible once per session.
// ─────────────────────────────────────────────────────────────────────────────
router.get(
  '/me',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId;

      let user = await prisma.user.findUnique({
        where: { id: userId },
        select: getMeSelect,
      });

      // First sign-in through Google or Apple: Supabase created the auth user,
      // so the Oshi account doesn't exist yet. Every sign-in path loads this
      // endpoint first, so it's where social accounts are set up (ADR-0026).
      let isJustCreated = false;
      if (!user) {
        const { data: authData, error: authError } =
          await supabaseAdmin.auth.admin.getUserById(userId);
        if (authError || !authData.user) {
          next(Errors.notFound('User'));
          return;
        }
        isJustCreated = await provisionUser(accountFromAuthUser(authData.user));
        user = await prisma.user.findUnique({
          where: { id: userId },
          select: getMeSelect,
        });
        if (!user) {
          throw Errors.internal('Could not set up the Oshi account for this sign-in.');
        }
      }

      // ── Compute notification_reask_due flag ───────────────────────────────
      let notificationReaskDue = false;

      if (
        user.notificationPermission === 'denied' &&
        !user.notificationReaskShown
      ) {
        const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
        if (user.createdAt < threeDaysAgo) {
          // Only query save count when the other conditions are met
          const saveCount = await prisma.save.count({
            where: { userId, deletedAt: null },
          });
          if (saveCount >= 3) {
            notificationReaskDue = true;
          }
        }
      }

      // ── Build response ────────────────────────────────────────────────────
      const response: Record<string, unknown> = formatUser(user);

      if (isJustCreated) {
        response.just_created = true;
      }

      if (notificationReaskDue) {
        response.notification_reask_due = true;
      }

      const now = new Date();
      const isPro = hasProAccess(user, now);

      // trialEndsAt also works once the account is 'free': the cron clears
      // subscription_expires_at, and the Trial is then 7 days from its start.
      const trialEnd = trialEndsAt(user);
      const isTrialEndDay =
        trialEnd !== null &&
        trialEnd.getTime() <= now.getTime() &&
        now.getTime() - trialEnd.getTime() < 24 * 60 * 60 * 1000;
      if (user.trialExpiryBannerDue && !isPro && isTrialEndDay) {
        response.trial_expiry_banner_due = true;
      }

      const fiveDaysAgo = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000);
      if (user.subscriptionStatus === 'trial' && isPro && user.createdAt < fiveDaysAgo) {
        response.upsell_banner_due = true;
      }

      if (!isPro) {
        response.downgrade_banner_due = true;
      }

      // PRD §3.7.5 — a soft-deleted user signing back in within the window is
      // offered a restore. Every sign-in path loads this endpoint, so it's the
      // one place the app learns the account is pending deletion.
      if (user.deletedAt !== null) {
        response.account_deleted_at = user.deletedAt.toISOString();
        response.purge_after = purgeDate(user.deletedAt).toISOString();
      }

      res.json(response);
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /users/me — update display name, timezone, notification permission
// ─────────────────────────────────────────────────────────────────────────────
router.patch(
  '/me',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = PatchMeSchema.safeParse(req.body);
      if (!parsed.success) {
        next(Errors.validation(parsed.error.flatten()));
        return;
      }

      const {
        display_name,
        timezone,
        notification_permission,
        last_opened_at,
        notification_reask_shown,
        analytics_opt_out,
      } = parsed.data;

      // Build update payload — only include provided fields
      const data: {
        displayName?: string;
        timezone?: string;
        notificationPermission?: string;
        lastOpenedAt?: Date;
        notificationReaskShown?: boolean;
        analyticsOptOut?: boolean;
      } = {};

      if (display_name !== undefined) data.displayName = display_name;
      if (timezone !== undefined) data.timezone = timezone;
      if (notification_permission !== undefined)
        data.notificationPermission = notification_permission;
      if (last_opened_at !== undefined)
        data.lastOpenedAt = new Date(last_opened_at);
      if (notification_reask_shown !== undefined)
        data.notificationReaskShown = notification_reask_shown;
      if (analytics_opt_out !== undefined) data.analyticsOptOut = analytics_opt_out;

      // A new zone can tie reminder times written while the zone was still
      // the "UTC" default to the local time they are there (ADR-0032).
      const before =
        timezone === undefined
          ? null
          : await prisma.user.findUnique({
              where: { id: req.userId },
              select: { timezone: true, reminderTime: true, reminderLocalTime: true },
            });

      const updated =
        before !== null && timezone !== undefined && before.timezone !== timezone
          ? await prisma.$transaction(async (tx) => {
              await anchorOnTimeZoneChange(tx, req.userId, before, timezone);
              return tx.user.update({ where: { id: req.userId }, data, select: userSelect });
            })
          : await prisma.user.update({
              where: { id: req.userId },
              data,
              select: userSelect,
            });

      res.json(formatUser(updated));
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /users/avatar — multipart upload to Supabase Storage
//
// Flow:
//   1. multer parses the multipart body and buffers the file in memory
//   2. Upload buffer to Supabase Storage at avatars/[user_id]/profile.jpg
//   3. Generate a signed URL (1-year TTL per API contract §5)
//   4. Persist the signed URL in users.avatar_url
//   5. Return { avatar_url }
//
// PRD §3.7.1: expose as avatars/[user_id]/profile.jpg (upsert enabled so
// re-uploads always overwrite the same path).
// Storage RLS (PRD §5.4): service role key bypasses RLS for this upload.
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/avatar',
  // Wrap multer in a middleware that converts its callback errors to next(err)
  (req: Request, res: Response, next: NextFunction) => {
    avatarUpload(req, res, (err) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          next(
            Errors.validation({
              _errors: [`File too large. Maximum size is ${AVATAR_MAX_BYTES / 1024} KB.`],
            }),
          );
        } else {
          next(Errors.validation({ _errors: [err.message] }));
        }
      } else if (err instanceof Error) {
        next(Errors.validation({ _errors: [err.message] }));
      } else {
        next();
      }
    });
  },
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.file) {
        next(
          Errors.validation({ _errors: ['No file provided. Send as multipart/form-data field "avatar".'] }),
        );
        return;
      }

      const userId = req.userId;
      const storagePath = `${userId}/profile.jpg`;
      const contentType = req.file.mimetype;

      // ── 1. Upload to Supabase Storage (upsert = overwrite if exists) ──────
      const { error: uploadError } = await supabaseAdmin.storage
        .from(AVATAR_BUCKET)
        .upload(storagePath, req.file.buffer, {
          contentType,
          upsert: true,
        });

      if (uploadError) {
        console.error('[users/avatar] Storage upload error:', uploadError.message);
        next(Errors.internal('Failed to upload avatar. Please try again.'));
        return;
      }

      // ── 2. Generate signed URL (1-year TTL) ───────────────────────────────
      const { data: signedData, error: signedError } = await supabaseAdmin.storage
        .from(AVATAR_BUCKET)
        .createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS);

      if (signedError || !signedData?.signedUrl) {
        console.error('[users/avatar] Signed URL error:', signedError?.message);
        next(Errors.internal('Avatar uploaded but failed to generate URL.'));
        return;
      }

      const avatarUrl = signedData.signedUrl;

      // ── 3. Persist avatar URL in user record ──────────────────────────────
      await prisma.user.update({
        where: { id: userId },
        data: { avatarUrl },
      });

      res.json({ avatar_url: avatarUrl });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /users/me/restore — undo account deletion within the window (PRD §3.7.5)
//
// Clears deleted_at so the nightly purge no longer targets the account.
// Nothing was removed at deletion time, so the account comes back intact.
// 404 when the account isn't pending deletion or the window has passed.
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/me/restore',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = await prisma.user.findUnique({
        where: { id: req.userId },
        select: { deletedAt: true },
      });

      if (!user || user.deletedAt === null || purgeDate(user.deletedAt) <= new Date()) {
        next(new AppError('NOT_FOUND', 'There is no account deletion to undo.', 404));
        return;
      }

      const restored = await prisma.user.update({
        where: { id: req.userId },
        data: { deletedAt: null },
        select: userSelect,
      });

      res.json(formatUser(restored));
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /users/me — initiate soft delete (PRD §3.7.5)
//
// Flow:
//   1. Set users.deleted_at = NOW() (30-day retention window)
//   2. Return 200 so the mobile app can clear local state and navigate to onboarding
//
// Notes:
//   - Supabase JWTs expire after 1 hour — no explicit session revocation needed
//     for the MVP. The mobile app clears SecureStore on receiving this response.
//   - The nightly purge (services/purgeService.ts) permanently removes the user,
//     all their rows, their avatar and their Supabase Auth account once
//     deleted_at < NOW() - 30 days.
//   - Users who sign in within the 30-day window are offered account restoration
//     (PRD §3.7.5 — handled by the auth flow, not this endpoint).
// ─────────────────────────────────────────────────────────────────────────────
router.delete(
  '/me',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId;

      const existing = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, deletedAt: true },
      });

      if (!existing || existing.deletedAt !== null) {
        next(Errors.notFound('User'));
        return;
      }

      await prisma.user.update({
        where: { id: userId },
        data: { deletedAt: new Date() },
      });

      // Mobile app is responsible for: clearing SecureStore, clearing Zustand,
      // and navigating to the Onboarding screen on receiving this 200.
      res.json({
        message:
          'Account deletion initiated. Your data will be permanently removed within 30 days.',
      });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
