/**
 * Who has Pro right now, on the phone. Same rule as the server's
 * hasProAccess (backend/src/services/planAccess.ts) and the web's
 * (web/src/lib/plan.ts); change all three together.
 *
 * 'pro' and 'trial' have Pro. 'cancelled' keeps Pro until
 * subscription_expires_at, the end of the period already paid for
 * (PRD §3.7.4); after that the account is on the Free plan, even before the
 * server's status catches up to 'free'.
 */
import type { AuthUser } from '../store/authStore';

type PlanFields = Pick<AuthUser, 'subscriptionStatus' | 'subscriptionExpiresAt'>;

export function hasProAccess(user: PlanFields | null | undefined, now: Date = new Date()): boolean {
  if (!user) return false;
  switch (user.subscriptionStatus) {
    case 'pro':
    case 'trial':
      return true;
    case 'cancelled':
      return (
        user.subscriptionExpiresAt !== undefined &&
        new Date(user.subscriptionExpiresAt).getTime() > now.getTime()
      );
    default:
      return false;
  }
}

/** The plan to show: a cancelled Pro whose time is up reads as Free. */
export function effectivePlan(
  user: PlanFields | null | undefined,
  now: Date = new Date(),
): AuthUser['subscriptionStatus'] {
  if (!user) return 'free';
  if (user.subscriptionStatus === 'cancelled' && !hasProAccess(user, now)) return 'free';
  return user.subscriptionStatus;
}

/** Short plan names for Settings and Profile; the Subscription screen uses the same ones. */
export const PLAN_NAMES: Record<AuthUser['subscriptionStatus'], string> = {
  pro: 'Oshi Pro',
  trial: 'Pro Trial',
  cancelled: 'Pro (cancelled)',
  free: 'Free',
};
