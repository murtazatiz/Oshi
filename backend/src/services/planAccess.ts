import type { Prisma } from '@prisma/client';

// ─────────────────────────────────────────────────────────────────────────────
// Who has Pro right now — the one rule every server Pro check uses.
//
// 'pro' and 'trial' have Pro. 'cancelled' (RevenueCat CANCELLATION or
// TRIAL_CANCELLED) keeps Pro until subscription_expires_at, the end of the
// period already paid for (PRD §3.7.4); EXPIRATION later sets 'free'. Checking
// the date as well means a late or missed EXPIRATION webhook can't leave
// someone on Pro after their time is up.
//
// The phone (app/src/utils/plan.ts) and the web (web/src/lib/plan.ts) copy
// this rule. Change all three together.
// ─────────────────────────────────────────────────────────────────────────────

/** The user columns hasProAccess reads. Spread into a Prisma `select`. */
export const PLAN_ACCESS_SELECT = {
  subscriptionStatus: true,
  subscriptionExpiresAt: true,
} as const;

export interface PlanAccessFields {
  subscriptionStatus: string;
  subscriptionExpiresAt: Date | null;
}

/** True when the account gets Pro features and skips the Free plan limits. */
export function hasProAccess(
  user: PlanAccessFields | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!user) return false;
  switch (user.subscriptionStatus) {
    case 'pro':
    case 'trial':
      return true;
    case 'cancelled':
      return (
        user.subscriptionExpiresAt !== null &&
        user.subscriptionExpiresAt.getTime() > now.getTime()
      );
    default:
      return false;
  }
}

/** The same rule as a Prisma filter on `users`. Combine it with `AND: [...]`. */
export function proAccessWhere(now: Date = new Date()): Prisma.UserWhereInput {
  return {
    OR: [
      { subscriptionStatus: { in: ['pro', 'trial'] } },
      { subscriptionStatus: 'cancelled', subscriptionExpiresAt: { gt: now } },
    ],
  };
}

/**
 * The same rule as a SQL condition for raw queries. `usersAlias` is the
 * `users` table's alias in that query: a fixed name from our own code, never
 * user input.
 */
export function proAccessSql(usersAlias: string): string {
  const u = usersAlias;
  return (
    `(${u}.subscription_status IN ('pro', 'trial') OR ` +
    `(${u}.subscription_status = 'cancelled' AND ${u}.subscription_expires_at > NOW()))`
  );
}
