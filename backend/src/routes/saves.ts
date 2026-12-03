import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { savesLimiter } from '../middleware/rateLimiter';
import { AppError, Errors } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { enqueueAiJob } from '../queue';
import {
  getSortedSaveIds,
  invalidateSmartSortCache,
} from '../services/smartSortService';
import { detectPlatform } from '../services/platform';
import { FREE_CUSTOM_CATEGORY_LIMIT, FREE_MONTHLY_SAVE_LIMIT } from '../constants/limits';
import { hasProAccess, PLAN_ACCESS_SELECT, proAccessWhere } from '../services/planAccess';
import { OTHER_CATEGORY_NAME } from '../constants/defaultCategories';
import type { Prisma } from '@prisma/client';

const router = Router();

// All saves routes require a valid Supabase JWT
router.use(requireAuth);

// ─────────────────────────────────────────────────────────────────────────────
// Prisma select — consistent shape used across all route handlers
// ─────────────────────────────────────────────────────────────────────────────

const saveSelect = {
  id: true,
  url: true,
  title: true,
  summary: true,
  thumbnailUrl: true,
  platform: true,
  contentType: true,
  tags: true,
  creatorName: true,
  estimatedTimeSeconds: true,
  aiConfidenceScore: true,
  processingStatus: true,
  status: true,
  linkStatus: true,
  savedAt: true,
  doneAt: true,
  skippedAt: true,
  viewedAt: true,
  userNote: true,
  manualSortOrder: true,
  userId: true,
  categoryId: true,
  deletedAt: true,
  category: {
    select: { id: true, name: true, emoji: true },
  },
} as const;

type SaveWithCategory = Prisma.SaveGetPayload<{ select: typeof saveSelect }>;

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Build the case-insensitive search filter shared by both sort paths in
 * GET /saves. Searches title, summary, user_note, creator_name.
 * Tags (JSONB array) full-text search requires a GIN index + $queryRaw;
 * it is not included here to keep the query in Prisma's type-safe layer.
 */
function buildSearchWhere(search: string | undefined): Prisma.SaveWhereInput {
  if (search === undefined || search.length === 0) return {};
  return {
    OR: [
      { title: { contains: search, mode: 'insensitive' as const } },
      { summary: { contains: search, mode: 'insensitive' as const } },
      { userNote: { contains: search, mode: 'insensitive' as const } },
      { creatorName: { contains: search, mode: 'insensitive' as const } },
    ],
  };
}

/**
 * Map a Prisma save row → API contract response shape (snake_case).
 * Omits null/undefined optional fields per API contract §1.
 */
function formatSave(save: SaveWithCategory): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: save.id,
    url: save.url,
    processing_status: save.processingStatus,
    status: save.status,
    link_status: save.linkStatus,
    saved_at: save.savedAt.toISOString(),
    // tags is always a JSON array — never return null
    tags: Array.isArray(save.tags) ? (save.tags as string[]) : [],
    category: save.category
      ? { id: save.category.id, name: save.category.name }
      : null,
  };

  // Optional fields — omit when null (API contract §1)
  if (save.title !== null) out.title = save.title;
  if (save.summary !== null) out.summary = save.summary;
  if (save.thumbnailUrl !== null) out.thumbnail_url = save.thumbnailUrl;
  if (save.platform !== null) out.platform = save.platform;
  if (save.contentType !== null) out.content_type = save.contentType;
  if (save.creatorName !== null) out.creator_name = save.creatorName;
  if (save.estimatedTimeSeconds !== null)
    out.estimated_time_seconds = save.estimatedTimeSeconds;
  if (save.aiConfidenceScore !== null)
    out.ai_confidence_score = save.aiConfidenceScore;
  if (save.doneAt !== null) out.done_at = save.doneAt?.toISOString();
  if (save.skippedAt !== null) out.skipped_at = save.skippedAt?.toISOString();
  if (save.viewedAt !== null) out.viewed_at = save.viewedAt?.toISOString();
  if (save.userNote !== null) out.user_note = save.userNote;
  if (save.manualSortOrder !== null) out.manual_sort_order = save.manualSortOrder;

  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Zod request schemas
// ─────────────────────────────────────────────────────────────────────────────

const PostSaveSchema = z.object({
  url: z.string().url('url must be a valid URL'),
  source_app: z.string().optional(),
});

const GetSavesSchema = z.object({
  category_id: z.string().uuid().optional(),
  status: z.enum(['unread', 'done', 'skipped']).optional(),
  sort: z
    .enum(['ai_recommended', 'recent', 'oldest', 'shortest', 'manual'])
    .default('ai_recommended'),
  search: z.string().max(200).optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(20),
});

const PatchSaveSchema = z.object({
  status: z.enum(['unread', 'done', 'skipped']).optional(),
  category_id: z.string().uuid().nullable().optional(),
  user_note: z.string().max(5000).nullable().optional(),
  manual_sort_order: z.number().int().nullable().optional(),
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /saves/check-duplicate
//
// IMPORTANT: registered BEFORE /:id so Express doesn't treat
// the literal string "check-duplicate" as a save UUID parameter.
// ─────────────────────────────────────────────────────────────────────────────
router.get(
  '/check-duplicate',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { url } = req.query;
      if (!url || typeof url !== 'string') {
        next(Errors.validation({ url: ['url query parameter is required'] }));
        return;
      }

      const existing = await prisma.save.findFirst({
        where: { userId: req.userId, url, deletedAt: null },
        select: { id: true },
      });

      res.json({ exists: !!existing, ...(existing ? { save_id: existing.id } : {}) });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /saves
//
// Query params: category_id, status, sort, search, cursor, limit
// Sort options: ai_recommended | recent | oldest | shortest | manual
// ─────────────────────────────────────────────────────────────────────────────
router.get(
  '/',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = GetSavesSchema.safeParse(req.query);
      if (!parsed.success) {
        next(Errors.validation(parsed.error.flatten()));
        return;
      }

      const { category_id, status, sort, search, cursor, limit } = parsed.data;
      const userId = req.userId;

      // ── Base WHERE clause (applied to all sort modes) ─────────────────────
      const searchWhere = buildSearchWhere(search);
      const baseWhere: Prisma.SaveWhereInput = {
        userId,
        deletedAt: null,
        ...(category_id !== undefined ? { categoryId: category_id } : {}),
        ...(status !== undefined ? { status } : {}),
        ...searchWhere,
      };

      // ── AI Recommended sort (PRD §3.2.2) ─────────────────────────────────
      if (sort === 'ai_recommended') {
        // Get the cached (or freshly computed) scored order from Redis.
        // The service caches per (userId × categoryId) for 1 hour.
        // On cache miss it queries the DB, scores, sorts, and writes back.
        const sortedEntries = await getSortedSaveIds(userId, category_id);

        // Build a position map for O(1) re-sort after fetching save data
        const idToRank = new Map(sortedEntries.map((e, i) => [e.id, i]));

        // Find where the cursor save sits in the sorted order so we know
        // which IDs to fetch (everything after the cursor)
        let startRank = 0;
        if (cursor) {
          const cursorRank = idToRank.get(cursor);
          if (cursorRank !== undefined) startRank = cursorRank + 1;
        }

        // Slice the sorted IDs starting at the cursor position
        const remainingIds = sortedEntries
          .slice(startRank)
          .map((e) => e.id);

        if (remainingIds.length === 0) {
          res.json({ saves: [], next_cursor: null, total_count: 0, has_more: false });
          return;
        }

        // Fetch actual save data for those IDs, applying status/search filters.
        // Also count the total across all pages (not just the current slice).
        const [filteredSaves, totalCount] = await Promise.all([
          prisma.save.findMany({
            where: {
              id: { in: remainingIds },
              // Re-apply the same status/search conditions (deletedAt is already
              // handled by the service not including deleted saves in the cache)
              deletedAt: null,
              ...(status !== undefined ? { status } : {}),
              ...searchWhere,
            },
            select: saveSelect,
          }),
          // Total count uses the full baseWhere (not sliced by cursor)
          prisma.save.count({ where: baseWhere }),
        ]);

        // Re-sort fetched saves according to the cached rank order
        filteredSaves.sort(
          (a, b) => (idToRank.get(a.id) ?? Infinity) - (idToRank.get(b.id) ?? Infinity),
        );

        const hasMore = filteredSaves.length > limit;
        const page = filteredSaves.slice(0, limit);

        res.json({
          saves: page.map(formatSave),
          next_cursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
          total_count: totalCount,
          has_more: hasMore,
        });
        return;
      }

      // ── Standard sorts — Prisma cursor-based pagination ───────────────────
      const orderBy = ((): Prisma.SaveOrderByWithRelationInput[] => {
        switch (sort) {
          case 'recent':
            return [{ savedAt: 'desc' }, { id: 'asc' }];
          case 'oldest':
            return [{ savedAt: 'asc' }, { id: 'asc' }];
          case 'shortest':
            return [
              { estimatedTimeSeconds: { sort: 'asc', nulls: 'last' } },
              { id: 'asc' },
            ];
          case 'manual':
            // Manual sort falls back to most-recent for items with no custom order
            return [
              { manualSortOrder: { sort: 'asc', nulls: 'last' } },
              { savedAt: 'desc' },
              { id: 'asc' },
            ];
          default:
            return [{ savedAt: 'desc' }, { id: 'asc' }];
        }
      })();

      // Fetch limit+1 rows to determine has_more without a second round-trip
      const [saves, totalCount] = await Promise.all([
        prisma.save.findMany({
          where: baseWhere,
          select: saveSelect,
          orderBy,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          take: limit + 1,
        }),
        prisma.save.count({ where: baseWhere }),
      ]);

      const hasMore = saves.length > limit;
      const page = hasMore ? saves.slice(0, limit) : saves;

      res.json({
        saves: page.map(formatSave),
        next_cursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
        total_count: totalCount,
        has_more: hasMore,
      });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /saves
//
// Rate limited 60/min/user (PRD §9).
// Returns 201 immediately — AI processing runs asynchronously via BullMQ.
// Response target: <300ms (PRD §10.1).
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/',
  savesLimiter,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = PostSaveSchema.safeParse(req.body);
      if (!parsed.success) {
        next(Errors.validation(parsed.error.flatten()));
        return;
      }

      const { url } = parsed.data;
      const userId = req.userId;

      // ── Fetch user (subscription + monthly counter) ───────────────────────
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          ...PLAN_ACCESS_SELECT,
          itemsSavedThisMonth: true,
          deletedAt: true,
        },
      });
      if (!user || user.deletedAt !== null) {
        next(Errors.notFound('User'));
        return;
      }

      // Pro, Trial, or a cancelled Pro still inside its paid period (§3.7.4).
      // One `now` so this and the atomic claim below agree at the boundary.
      const now = new Date();
      const isPro = hasProAccess(user, now);

      // ── Free tier save limit — PRD §8.1 (20 saves/month) ─────────────────
      // Fast path: refuse early, before the duplicate check, as before. Not
      // the binding check: that's the atomic UPDATE at the insert below.
      if (!isPro && user.itemsSavedThisMonth >= FREE_MONTHLY_SAVE_LIMIT) {
        next(Errors.saveLimitReached());
        return;
      }

      // ── Downgraded with too many categories — PRD §3.7.4 ──────────────────
      // A user who created more than 3 custom categories while on Pro keeps
      // them all after downgrading, but can't add new saves until they're
      // back within the free limit (or upgrade). Seeded defaults don't count.
      if (!isPro) {
        const customCategoryCount = await prisma.category.count({
          where: { userId, isSystemDefault: false },
        });
        if (customCategoryCount > FREE_CUSTOM_CATEGORY_LIMIT) {
          next(
            new AppError(
              'CATEGORY_LIMIT_REACHED',
              `The free plan allows ${FREE_CUSTOM_CATEGORY_LIMIT} custom categories and you have ${customCategoryCount}. ` +
                'Delete some, or upgrade to Oshi Pro, to keep saving.',
              403,
            ),
          );
          return;
        }
      }

      // ── Duplicate URL check — API contract §3 ─────────────────────────────
      const existing = await prisma.save.findFirst({
        where: { userId, url, deletedAt: null },
        select: saveSelect,
      });
      if (existing) {
        res.status(200).json({ ...formatSave(existing), duplicate: true });
        return;
      }

      // ── Detect platform for the immediate response ─────────────────────────
      // (shared module; the worker re-detects authoritatively during metadata fetch)
      const platform = detectPlatform(url);

      // ── Default category: 'Other' (seeded at signup for every user) ───────
      const otherCategory = await prisma.category.findFirst({
        where: { userId, name: OTHER_CATEGORY_NAME },
        select: { id: true },
      });

      // ── Atomic: claim a slot in the monthly limit + create the save row ───
      // The check above is only a fast path. Two requests that arrive together
      // (phone and web at once) can both read 19 and pass it, so the real
      // check is here: one UPDATE that adds 1 only while the person has Pro
      // (proAccessWhere, the same rule as isPro) or is still under the limit.
      // Postgres locks the user row for it, so the second request waits,
      // re-reads the new count, and matches no row. Same transaction as the insert: if either fails, neither sticks.
      const newSave = await prisma.$transaction(async (tx) => {
        const { count } = await tx.user.updateMany({
          where: {
            id: userId,
            OR: [
              proAccessWhere(now),
              { itemsSavedThisMonth: { lt: FREE_MONTHLY_SAVE_LIMIT } },
            ],
          },
          data: { itemsSavedThisMonth: { increment: 1 } },
        });
        if (count !== 1) throw Errors.saveLimitReached();

        return tx.save.create({
          data: {
            userId,
            url,
            platform,
            processingStatus: 'pending',
            status: 'unread',
            linkStatus: 'active',
            categoryId: otherCategory?.id ?? null,
            tags: [],
          },
          select: saveSelect,
        });
      });

      // ── Enqueue AI processing — Pro users get priority queue (PRD §8.2) ───
      await enqueueAiJob({ saveId: newSave.id, url, platform }, isPro);

      // ── Invalidate smart sort cache (PRD §3.2.2) ──────────────────────────
      // A new save changes the recency ranking for this user's library.
      // Always invalidate the 'all' view and the assigned category view.
      await invalidateSmartSortCache(userId, newSave.categoryId);

      res.status(201).json(formatSave(newSave));
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /saves/bulk — one change to many Saves (#22, API contract §3)
//
// The web app's multi-select: mark Done / Skipped / Unread, move, delete, and
// the undo of each (status and move back, restore). One request instead of
// one per Save, so a big selection stays well inside the 120/min limit and
// lands in one go. Same rules as the single-Save routes: status sets or
// clears done_at / skipped_at, delete is soft, restore clears deleted_at.
// Ids that aren't the person's, or aren't in the right state (already deleted,
// not deleted), are skipped; the response lists the ones it changed.
// ─────────────────────────────────────────────────────────────────────────────
const BULK_MAX = 500;
const BulkIds = z.array(z.string().uuid()).min(1).max(BULK_MAX);
const BulkSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status'), ids: BulkIds, status: z.enum(['unread', 'done', 'skipped']) }),
  z.object({ action: z.literal('move'), ids: BulkIds, category_id: z.string().uuid().nullable() }),
  z.object({ action: z.literal('delete'), ids: BulkIds }),
  z.object({ action: z.literal('restore'), ids: BulkIds }),
]);

/** The status fields a status change writes, as PATCH /saves/:id does. */
function statusData(status: 'unread' | 'done' | 'skipped'): Prisma.SaveUpdateManyMutationInput {
  const now = new Date();
  if (status === 'done') return { status, doneAt: now, skippedAt: null };
  if (status === 'skipped') return { status, skippedAt: now, doneAt: null };
  return { status, doneAt: null, skippedAt: null };
}

router.post(
  '/bulk',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = BulkSchema.safeParse(req.body);
      if (!parsed.success) {
        next(Errors.validation(parsed.error.flatten()));
        return;
      }
      const body = parsed.data;
      const ids = [...new Set(body.ids)];
      const isRestore = body.action === 'restore';

      if (body.action === 'move' && body.category_id !== null) {
        const cat = await prisma.category.findFirst({
          where: { id: body.category_id, userId: req.userId },
          select: { id: true },
        });
        if (!cat) {
          next(Errors.notFound('Category'));
          return;
        }
      }

      // Only the person's own Saves, in the state this action needs.
      const targets = await prisma.save.findMany({
        where: { id: { in: ids }, userId: req.userId, deletedAt: isRestore ? { not: null } : null },
        select: { id: true, categoryId: true },
      });
      const targetIds = targets.map((t) => t.id);
      if (targetIds.length === 0) {
        res.json({ ids: [] });
        return;
      }

      let data: Prisma.SaveUpdateManyMutationInput | Prisma.SaveUncheckedUpdateManyInput;
      if (body.action === 'status') data = statusData(body.status);
      else if (body.action === 'move') data = { categoryId: body.category_id };
      else if (body.action === 'delete') data = { deletedAt: new Date() };
      else data = { deletedAt: null };

      await prisma.save.updateMany({
        where: { id: { in: targetIds }, userId: req.userId, deletedAt: isRestore ? { not: null } : null },
        data,
      });

      // Every Category whose ranking changed, as the single routes do (PRD §3.2.2).
      const categories = new Set<string | null>(targets.map((t) => t.categoryId));
      if (body.action === 'move') categories.add(body.category_id);
      await invalidateSmartSortCache(req.userId, ...categories);

      res.json({ ids: targetIds });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /saves/:id — full save detail
// ─────────────────────────────────────────────────────────────────────────────
router.get(
  '/:id',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // req.params is typed as ParamsDictionary = { [key: string]: string }
      // The explicit cast guards against exactOptionalPropertyTypes strictness.
      const saveId = req.params['id'] as string;

      const save = await prisma.save.findFirst({
        where: { id: saveId, userId: req.userId, deletedAt: null },
        select: saveSelect,
      });
      if (!save) {
        next(Errors.notFound('Save'));
        return;
      }

      res.json(formatSave(save));
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /saves/:id
//
// Allowed fields: status, category_id, user_note, manual_sort_order.
// status='done'    → done_at = NOW(), skipped_at = null
// status='skipped' → skipped_at = NOW(), done_at = null
// status='unread'  → both timestamps cleared
// ─────────────────────────────────────────────────────────────────────────────
router.patch(
  '/:id',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = PatchSaveSchema.safeParse(req.body);
      if (!parsed.success) {
        next(Errors.validation(parsed.error.flatten()));
        return;
      }

      const saveId = req.params['id'] as string;
      const { status, category_id, user_note, manual_sort_order } = parsed.data;

      // Verify ownership — categoryId doubles as the OLD category for cache
      // invalidation below, so no second pre-update fetch is needed.
      const existing = await prisma.save.findFirst({
        where: { id: saveId, userId: req.userId, deletedAt: null },
        select: { id: true, categoryId: true },
      });
      if (!existing) {
        next(Errors.notFound('Save'));
        return;
      }

      // Verify the target category belongs to this user
      if (category_id !== undefined && category_id !== null) {
        const cat = await prisma.category.findFirst({
          where: { id: category_id, userId: req.userId },
          select: { id: true },
        });
        if (!cat) {
          next(Errors.notFound('Category'));
          return;
        }
      }

      const data: Prisma.SaveUpdateInput = {};

      if (status !== undefined) {
        data.status = status;
        if (status === 'done') {
          data.doneAt = new Date();
          data.skippedAt = null;
        } else if (status === 'skipped') {
          data.skippedAt = new Date();
          data.doneAt = null;
        } else {
          // Reverting to 'unread' clears both timestamps
          data.doneAt = null;
          data.skippedAt = null;
        }
      }

      // In Prisma 5, FK fields on relations are updated via the relation object
      if (category_id !== undefined) {
        if (category_id === null) {
          data.category = { disconnect: true };
        } else {
          data.category = { connect: { id: category_id } };
        }
      }

      if (user_note !== undefined) data.userNote = user_note;
      if (manual_sort_order !== undefined) data.manualSortOrder = manual_sort_order;

      const updated = await prisma.save.update({
        where: { id: saveId },
        data,
        select: saveSelect,
      });

      // ── Invalidate smart sort cache (PRD §3.2.2) ──────────────────────────
      // Invalidate when:
      //   • status → done or skipped (changes smart sort ranking)
      //   • category changes (affects both old and new category caches)
      const statusChanged =
        status === 'done' || status === 'skipped' || status === 'unread';
      const categoryChanged = category_id !== undefined;

      if (statusChanged || categoryChanged) {
        // Pass old categoryId (before update) and new categoryId so both
        // category-specific caches are cleared.
        await invalidateSmartSortCache(
          req.userId,
          existing.categoryId,        // old category
          updated.categoryId,         // new category (may be same)
        );
      }

      res.json(formatSave(updated));
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /saves/:id — soft delete (sets deleted_at = NOW())
//
// Record is excluded from all GET queries immediately.
// Permanently purged after 7 days by the nightly purge (services/purgeService.ts).
// ─────────────────────────────────────────────────────────────────────────────
router.delete(
  '/:id',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const saveId = req.params['id'] as string;

      const existing = await prisma.save.findFirst({
        where: { id: saveId, userId: req.userId, deletedAt: null },
        select: { id: true, categoryId: true },
      });
      if (!existing) {
        next(Errors.notFound('Save'));
        return;
      }

      await prisma.save.update({
        where: { id: saveId },
        data: { deletedAt: new Date() },
      });

      // ── Invalidate smart sort cache (PRD §3.2.2) ──────────────────────────
      // A deleted save changes the ranking exactly like a status change does;
      // without this, the cached order references the deleted ID for up to 1h
      // (POST and PATCH already invalidate — DELETE was the missing third leg).
      await invalidateSmartSortCache(req.userId, existing.categoryId);

      res.status(204).send();
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /saves/:id/restore — undo a soft delete
//
// Clears deleted_at on a save the user soft-deleted (the undo toast's
// "deleted" path). Status and done/skipped timestamps were untouched by the
// delete, so clearing the flag restores the save exactly as it was.
// A PATCH cannot do this — every other route (correctly) filters
// deletedAt: null, which is why undo-after-delete used to 404.
// 404 when the save doesn't exist, isn't deleted, or was already purged.
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/:id/restore',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const saveId = req.params['id'] as string;

      const deleted = await prisma.save.findFirst({
        where: { id: saveId, userId: req.userId, deletedAt: { not: null } },
        select: { id: true, categoryId: true },
      });
      if (!deleted) {
        next(Errors.notFound('Save'));
        return;
      }

      const restored = await prisma.save.update({
        where: { id: saveId },
        data: { deletedAt: null },
        select: saveSelect,
      });

      // Restoring re-adds the save to rankings — same contract as DELETE
      await invalidateSmartSortCache(req.userId, deleted.categoryId);

      res.json(formatSave(restored));
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /saves/:id/retry — re-queue a failed AI processing job
//
// Only saves with processing_status='failed' are eligible (PRD §3.3.3).
// Resets processing_status → 'pending' so the card shows the Processing state.
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/:id/retry',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const saveId = req.params['id'] as string;

      const save = await prisma.save.findFirst({
        where: { id: saveId, userId: req.userId, deletedAt: null },
        select: {
          id: true,
          url: true,
          platform: true,
          processingStatus: true,
        },
      });
      if (!save) {
        next(Errors.notFound('Save'));
        return;
      }

      if (save.processingStatus !== 'failed') {
        next(
          new AppError(
            'VALIDATION_ERROR',
            'Only saves with processing_status="failed" can be retried.',
            422,
          ),
        );
        return;
      }

      // Determine queue priority from user's subscription status
      const user = await prisma.user.findUnique({
        where: { id: req.userId },
        select: PLAN_ACCESS_SELECT,
      });
      const isPro = hasProAccess(user);

      // Reset status so the mobile app reflects the Processing state via Realtime
      await prisma.save.update({
        where: { id: saveId },
        data: { processingStatus: 'pending' },
      });

      await enqueueAiJob(
        { saveId: save.id, url: save.url, platform: save.platform ?? 'other' },
        isPro,
      );

      res.json({ queued: true, save_id: saveId });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
