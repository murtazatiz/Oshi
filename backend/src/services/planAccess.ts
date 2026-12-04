import type { Prisma } from '@prisma/client';

// ─────────────────────────────────────────────────────────────────────────────
// Who has Pro right now — the one rule every server Pro check uses.
//
// 'pro' has Pro. 'trial' has Pro until the Trial ends (trialEndsAt): the
// store's trial end in subscription_expires_at for a trial started through
// RevenueCat, otherwise 7 days after trial_started_at, the Trial every new
// account gets (PRD §8.1). The trial-end cron then sets 'free'
// (services/trial.ts). 'cancelled' (RevenueCat CANCELLATION or
// TRIAL_CANCELLED) keeps Pro until subscription_expires_at, the end of the
// period already paid for (PRD §3.7.4); EXPIRATION later sets 'free'.
// Checking the dates as well means a late cron run or a missed webhook can't
// leave someone on Pro after their time is up.
//
// The phone (app/src/utils/plan.ts) and the web (web/src/lib/plan.ts) copy
// this rule. Change all three together.
// ─────────────────────────────────────────────────────────────────────────────

/** How long a Trial lasts (PRD §8.1, §8.2). */
export const TRIAL_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

/** The user columns hasProAccess reads. Spread into a Prisma `select`. */
export const PLAN_ACCESS_SELECT = {
  subscriptionStatus: true,
  subscriptionExpiresAt: true,
  trialStartedAt: true,
} as const;

export interface PlanAccessFields {
  subscriptionStatus: string;
  subscriptionExpiresAt: Date | null;
  trialStartedAt: Date | null;
}

/**
 * When the account's Trial ends: the store's date for a trial started through
 * RevenueCat, else 7 days after it started. Null when neither is known; a
 * Trial with no dates counts as over.
 */
export function trialEndsAt(
  user: Pick<PlanAccessFields, 'subscriptionExpiresAt' | 'trialStartedAt'>,
): Date | null {
  if (user.subscriptionExpiresAt !== null) return user.subscriptionExpiresAt;
  if (user.trialStartedAt !== null) {
    return new Date(user.trialStartedAt.getTime() + TRIAL_DURATION_MS);
  }
  return null;
}

/** True when the account gets Pro features and skips the Free plan limits. */
export function hasProAccess(
  user: PlanAccessFields | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!user) return false;
  switch (user.subscriptionStatus) {
    case 'pro':
      return true;
    case 'trial': {
      const endsAt = trialEndsAt(user);
      return endsAt !== null && endsAt.getTime() > now.getTime();
    }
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
      { subscriptionStatus: 'pro' },
      { subscriptionStatus: 'trial', subscriptionExpiresAt: { gt: now } },
      {
        subscriptionStatus: 'trial',
        subscriptionExpiresAt: null,
        trialStartedAt: { gt: new Date(now.getTime() - TRIAL_DURATION_MS) },
      },
      { subscriptionStatus: 'cancelled', subscriptionExpiresAt: { gt: now } },
    ],
  };
}

/**
 * Accounts still marked 'trial' whose Trial is over (the opposite of the
 * 'trial' part of proAccessWhere): the trial-end cron moves them to 'free'.
 */
export function endedTrialWhere(now: Date = new Date()): Prisma.UserWhereInput {
  return {
    subscriptionStatus: 'trial',
    OR: [
      { subscriptionExpiresAt: { lte: now } },
      {
        subscriptionExpiresAt: null,
        trialStartedAt: { lte: new Date(now.getTime() - TRIAL_DURATION_MS) },
      },
      { subscriptionExpiresAt: null, trialStartedAt: null },
    ],
  };
}

/**
 * The same rule as a SQL condition for raw queries. `usersAlias` is the
 * `users` table's alias in that query: a fixed name from our own code, never
 * user input. '7 days' is TRIAL_DURATION_MS.
 */
export function proAccessSql(usersAlias: string): string {
  const u = usersAlias;
  return (
    `(${u}.subscription_status = 'pro' OR ` +
    `(${u}.subscription_status = 'trial' AND ` +
    `COALESCE(${u}.subscription_expires_at, ${u}.trial_started_at + INTERVAL '7 days') > NOW()) OR ` +
    `(${u}.subscription_status = 'cancelled' AND ${u}.subscription_expires_at > NOW()))`
  );
}
