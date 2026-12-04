/**
 * Who has Pro right now, on the phone. Same rule as the server's
 * hasProAccess (backend/src/services/planAccess.ts) and the web's
 * (web/src/lib/plan.ts); change all three together.
 *
 * 'pro' has Pro. 'trial' has Pro until the Trial ends (trialEndsAt: the
 * store's trial end, else 7 days after it started; a Trial with no dates is
 * over). 'cancelled' keeps Pro until subscription_expires_at, the end of the
 * period already paid for (PRD §3.7.4). After either, the account is on the
 * Free plan, even before the server's status catches up to 'free'.
 */
import type { AuthUser } from '../store/authStore';

export type PlanFields = Pick<AuthUser, 'subscriptionStatus' | 'subscriptionExpiresAt' | 'trialStartedAt'>;

/** The server's trial length (TRIAL_DURATION_MS in backend/src/services/planAccess.ts). */
const TRIAL_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

/** When the Trial ends: the stored expiry (a store trial), or 7 days after it started. */
export function trialEndsAt(user: Pick<AuthUser, 'subscriptionExpiresAt' | 'trialStartedAt'>): Date | null {
  if (user.subscriptionExpiresAt) return new Date(user.subscriptionExpiresAt);
  if (user.trialStartedAt) return new Date(new Date(user.trialStartedAt).getTime() + TRIAL_DURATION_MS);
  return null;
}

export function hasProAccess(user: PlanFields | null | undefined, now: Date = new Date()): boolean {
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
        user.subscriptionExpiresAt !== undefined &&
        new Date(user.subscriptionExpiresAt).getTime() > now.getTime()
      );
    default:
      return false;
  }
}

/** The plan to show: a Trial that's over, or a cancelled Pro whose time is up, reads as Free. */
export function effectivePlan(
  user: PlanFields | null | undefined,
  now: Date = new Date(),
): AuthUser['subscriptionStatus'] {
  if (!user) return 'free';
  const status = user.subscriptionStatus;
  if ((status === 'trial' || status === 'cancelled') && !hasProAccess(user, now)) return 'free';
  return status;
}

/** Short plan names for Settings and Profile; the Subscription screen uses the same ones. */
export const PLAN_NAMES: Record<AuthUser['subscriptionStatus'], string> = {
  pro: 'Oshi Pro',
  trial: 'Pro Trial',
  cancelled: 'Pro (cancelled)',
  free: 'Free',
};
