import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { Errors } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { invalidateSmartSortCache } from '../services/smartSortService';
import { slugifyCategoryName } from '../services/notificationService';
import { FREE_CUSTOM_CATEGORY_LIMIT } from '../constants/limits';
import { OTHER_CATEGORY_NAME } from '../constants/defaultCategories';
import { apiReminderTime, parseUtcMinutes, reminderTimeToStore } from '../services/reminderTime';
import type { Prisma } from '@prisma/client';

const router = Router();

router.use(requireAuth);

// ─────────────────────────────────────────────────────────────────────────────
// Zod schemas
// ─────────────────────────────────────────────────────────────────────────────

// Names are trimmed before the length check, so "  " is refused and
// " Travel " is stored (and compared) as "Travel".
const CategoryNameSchema = z.string().trim().min(1).max(50);

const PostCategorySchema = z.object({
  name: CategoryNameSchema,
  emoji: z.string().min(1).max(10).default('📌'),
  sort_order: z.number().int().min(0).optional(),
});

const PatchCategorySchema = z.object({
  name: CategoryNameSchema.optional(),
  emoji: z.string().min(1).max(10).optional(),
  /**
   * Pro per-category reminder (PRD §3.7.2), UTC "HH:MM:SS+00" as the apps
   * convert it with today's offset; null clears it. Kept as the local time it
   * stands for in the owner's users.timezone too (ADR-0032).
   */
  reminder_override_time: z
    .string()
    .regex(/^\d{2}:\d{2}:\d{2}[+-]\d{2}(:\d{2})?$/, 'reminder_override_time must be like "19:00:00+00"')
    .refine((t) => parseUtcMinutes(t) !== null, 'reminder_override_time must be a real time of day')
    .nullable()
    .optional(),
  sort_order: z.number().int().min(0).optional(),
});

// ─────────────────────────────────────────────────────────────────────────────
// Name rules (API contract §4)
//
// The AI matches its answer to the user's category names ignoring case
// (aiService.resolveCategoryId), so two categories can't share a name that
// way. Same comparison as the web app's nameProblem (web/src/lib/categoryRules.ts)
// and the phone's (app/src/utils/categoryRules.ts).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Another of the user's categories already called `name` (trimmed, ignoring
 * case), or null. `exceptId` is the category being renamed, which may keep
 * its own name in a different case.
 */
async function findNameClash(
  userId: string,
  name: string,
  exceptId: string | null,
): Promise<{ id: string; name: string } | null> {
  const wanted = name.trim().toLowerCase();
  // A person has a few dozen categories at most: compare here rather than
  // rely on the database's collation for case and spaces.
  const categories = await prisma.category.findMany({
    where: { userId },
    select: { id: true, name: true },
  });
  return (
    categories.find((c) => c.id !== exceptId && c.name.trim().toLowerCase() === wanted) ?? null
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Shared formatting helper
// ─────────────────────────────────────────────────────────────────────────────

/** The columns formatCategory reads; every route selects exactly these. */
const categorySelect = {
  id: true,
  name: true,
  emoji: true,
  sortOrder: true,
  isSystemDefault: true,
  reminderOverrideTime: true,
  reminderOverrideLocalTime: true,
  createdAt: true,
} as const;

/** `timeZone` is the owner's users.timezone, for the reminder override time. */
function formatCategory(
  cat: {
    id: string;
    name: string;
    emoji: string;
    sortOrder: number;
    isSystemDefault: boolean;
    reminderOverrideTime: string | null;
    reminderOverrideLocalTime: string | null;
    createdAt: Date;
  },
  counts: { unread: number; total: number },
  timeZone: string,
): Record<string, unknown> {
  return {
    id: cat.id,
    name: cat.name,
    // Deep-link slug (oshi://library/:categorySlug, PRD §4) — same formula
    // the reminder notifications use.
    slug: slugifyCategoryName(cat.name),
    emoji: cat.emoji,
    sort_order: cat.sortOrder,
    is_system_default: cat.isSystemDefault,
    unread_count: counts.unread,
    total_count: counts.total,
    created_at: cat.createdAt.toISOString(),
    // Omit when null (API contract §1). The UTC time today's offset gives the
    // stored local time, so the apps show the time that was picked (ADR-0032).
    ...(cat.reminderOverrideTime !== null
      ? {
          reminder_override_time: apiReminderTime(
            { utc: cat.reminderOverrideTime, local: cat.reminderOverrideLocalTime },
            timeZone,
          ),
        }
      : {}),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /categories
//
// Returns all categories for the authenticated user with unread and total
// save counts. Sorted by sort_order ASC, then created_at ASC.
// ─────────────────────────────────────────────────────────────────────────────
router.get(
  '/',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId;

      // Fetch categories, save counts and the owner's time zone in parallel
      const [categories, totalCounts, unreadCounts, owner] = await Promise.all([
        prisma.category.findMany({
          where: { userId },
          select: categorySelect,
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        }),
        // Total saves per category (not deleted)
        prisma.save.groupBy({
          by: ['categoryId'],
          where: { userId, deletedAt: null },
          _count: { id: true },
        }),
        // Unread saves per category (not deleted)
        prisma.save.groupBy({
          by: ['categoryId'],
          where: { userId, deletedAt: null, status: 'unread' },
          _count: { id: true },
        }),
        prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } }),
      ]);
      const timeZone = owner?.timezone ?? 'UTC';

      // Build lookup maps from categoryId → count
      const totalMap = new Map(totalCounts.map((r) => [r.categoryId, r._count.id]));
      const unreadMap = new Map(unreadCounts.map((r) => [r.categoryId, r._count.id]));

      res.json({
        categories: categories.map((cat) =>
          formatCategory(
            cat,
            {
              total: totalMap.get(cat.id) ?? 0,
              unread: unreadMap.get(cat.id) ?? 0,
            },
            timeZone,
          ),
        ),
      });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /categories
//
// Free tier limit: 3 active categories max (PRD §8.1, API contract §4).
// Pro users: unlimited. A name another category has (ignoring case) is
// refused with 409 CATEGORY_NAME_TAKEN, checked before the limit so nobody
// is sent to the paywall for a category they already have.
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = PostCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        next(Errors.validation(parsed.error.flatten()));
        return;
      }

      const userId = req.userId;
      const { name, emoji, sort_order } = parsed.data;

      const clash = await findNameClash(userId, name, null);
      if (clash) {
        next(Errors.categoryNameTaken(clash.name));
        return;
      }

      // ── Free tier category limit check ────────────────────────────────────
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { subscriptionStatus: true, timezone: true },
      });

      const isPro =
        user?.subscriptionStatus === 'pro' || user?.subscriptionStatus === 'trial';

      // PRD §8.1/§8.3: free users get 3 CUSTOM categories on top of the 11
      // seeded defaults — counting all categories would block every free
      // user forever, since each starts with 11.
      if (!isPro) {
        const customCategoryCount = await prisma.category.count({
          where: { userId, isSystemDefault: false },
        });
        if (customCategoryCount >= FREE_CUSTOM_CATEGORY_LIMIT) {
          next(Errors.categoryLimitReached());
          return;
        }
      }

      // Determine next sort_order if not provided
      const nextSortOrder =
        sort_order !== undefined
          ? sort_order
          : await prisma.category
              .aggregate({ where: { userId }, _max: { sortOrder: true } })
              .then((r) => (r._max.sortOrder ?? -1) + 1);

      const category = await prisma.category.create({
        data: {
          userId,
          name,
          emoji,
          sortOrder: nextSortOrder,
          isSystemDefault: false,
        },
        select: categorySelect,
      });

      res.status(201).json(formatCategory(category, { unread: 0, total: 0 }, user?.timezone ?? 'UTC'));
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /categories/:id
//
// Updates name, emoji, reminder_override_time (Pro feature), sort_order.
// Name rules apply only when the name actually changes, so an older phone
// build that always sends the name can still change an emoji:
//   - "Other" keeps its name (422 VALIDATION_ERROR).
//   - Another category's name, ignoring case, is refused (409 CATEGORY_NAME_TAKEN).
// ─────────────────────────────────────────────────────────────────────────────
router.patch(
  '/:id',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = PatchCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        next(Errors.validation(parsed.error.flatten()));
        return;
      }

      const categoryId = req.params['id'] as string;
      const userId = req.userId;
      const { name, emoji, reminder_override_time, sort_order } = parsed.data;

      // Verify ownership
      const existing = await prisma.category.findFirst({
        where: { id: categoryId, userId },
        select: { id: true, name: true },
      });
      if (!existing) {
        next(Errors.notFound('Category'));
        return;
      }

      if (name !== undefined && name !== existing.name) {
        if (existing.name === OTHER_CATEGORY_NAME) {
          next(Errors.otherCategoryLocked('renamed'));
          return;
        }
        const clash = await findNameClash(userId, name, categoryId);
        if (clash) {
          next(Errors.categoryNameTaken(clash.name));
          return;
        }
      }

      const owner = await prisma.user.findUnique({
        where: { id: userId },
        select: { subscriptionStatus: true, timezone: true },
      });
      const timeZone = owner?.timezone ?? 'UTC';

      // Setting a per-category reminder is Pro-only; clearing one is always allowed
      if (typeof reminder_override_time === 'string') {
        const isPro = owner?.subscriptionStatus === 'pro' || owner?.subscriptionStatus === 'trial';
        if (!isPro) {
          next(Errors.forbidden('Per-category reminder times are an Oshi Pro feature.'));
          return;
        }
      }

      const data: Prisma.CategoryUpdateInput = {};
      if (name !== undefined) data.name = name;
      if (emoji !== undefined) data.emoji = emoji;
      if (reminder_override_time === null) {
        data.reminderOverrideTime = null;
        data.reminderOverrideLocalTime = null;
      } else if (reminder_override_time !== undefined) {
        // Validated above, so it parses
        const stored = reminderTimeToStore(reminder_override_time, timeZone);
        if (stored) {
          data.reminderOverrideTime = stored.utc;
          data.reminderOverrideLocalTime = stored.local;
        }
      }
      if (sort_order !== undefined) data.sortOrder = sort_order;

      const updated = await prisma.category.update({
        where: { id: categoryId },
        data,
        select: categorySelect,
      });

      // Category name/emoji changes affect smart sort display — invalidate cache
      await invalidateSmartSortCache(userId, categoryId);

      // Real counts — previously hardcoded to 0 even for populated categories
      const [total, unread] = await Promise.all([
        prisma.save.count({ where: { userId, categoryId, deletedAt: null } }),
        prisma.save.count({
          where: { userId, categoryId, status: 'unread', deletedAt: null },
        }),
      ]);

      res.json(formatCategory(updated, { unread, total }, timeZone));
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /categories/:id
//
// Business rules (API contract §4, PRD §3.7.3):
//   1. Cannot delete the 'Other' category — it is the global fallback.
//   2. All saves in the deleted category are moved to 'Other' first.
//   3. Then the category itself is deleted.
// ─────────────────────────────────────────────────────────────────────────────
router.delete(
  '/:id',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const categoryId = req.params['id'] as string;
      const userId = req.userId;

      // Verify ownership and fetch the category name
      const category = await prisma.category.findFirst({
        where: { id: categoryId, userId },
        select: { id: true, name: true },
      });
      if (!category) {
        next(Errors.notFound('Category'));
        return;
      }

      // Prevent deleting the 'Other' category — it is the universal fallback
      if (category.name === OTHER_CATEGORY_NAME) {
        next(Errors.otherCategoryLocked('deleted'));
        return;
      }

      // Find the user's 'Other' category to receive the orphaned saves
      const otherCategory = await prisma.category.findFirst({
        where: { userId, name: OTHER_CATEGORY_NAME },
        select: { id: true },
      });

      // Atomically: re-home saves → delete category
      await prisma.$transaction([
        // Move all saves (including done/skipped) to Other
        prisma.save.updateMany({
          where: { categoryId, userId, deletedAt: null },
          data: {
            categoryId: otherCategory?.id ?? null,
          },
        }),
        // Delete the category
        prisma.category.delete({ where: { id: categoryId } }),
      ]);

      // Invalidate smart sort for both the deleted category and Other
      await invalidateSmartSortCache(userId, categoryId, otherCategory?.id);

      res.status(204).send();
    } catch (err) {
      next(err);
    }
  },
);

export default router;
