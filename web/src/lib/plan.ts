/**
 * Who has Pro, and the plan summary in Settings (#18), worded as the phone's
 * Subscription screen words it (app/src/screens/settings/SubscriptionScreen.tsx).
 */
import { FREE_CUSTOM_CATEGORY_LIMIT, FREE_MONTHLY_SAVE_LIMIT } from './limits';
import type { Profile, SubscriptionStatus } from './types';

type PlanFields = Pick<Profile, 'subscription_status' | 'subscription_expires_at' | 'trial_started_at'>;

const DAY_MS = 24 * 60 * 60 * 1000;
/** The server's trial length (TRIAL_DURATION_MS in backend/src/services/planAccess.ts). */
const TRIAL_DURATION_MS = 7 * DAY_MS;

/** When the Trial ends: the stored expiry (a store trial), or 7 days after it started. */
export function trialEndsAt(profile: Pick<Profile, 'subscription_expires_at' | 'trial_started_at'>): Date | null {
  if (profile.subscription_expires_at) return new Date(profile.subscription_expires_at);
  if (profile.trial_started_at) return new Date(new Date(profile.trial_started_at).getTime() + TRIAL_DURATION_MS);
  return null;
}

/**
 * Whether the account has Pro right now. Same rule as the server's
 * hasProAccess (backend/src/services/planAccess.ts) and the phone's
 * (app/src/utils/plan.ts); change all three together. 'pro' has Pro; 'trial'
 * has it until the Trial ends (trialEndsAt; a Trial with no dates is over);
 * 'cancelled' keeps it until subscription_expires_at, the end of the period
 * already paid for (PRD §3.7.4).
 */
export function hasProAccess(profile: PlanFields | null | undefined, now: Date = new Date()): boolean {
  if (!profile) return false;
  switch (profile.subscription_status) {
    case 'pro':
      return true;
    case 'trial': {
      const endsAt = trialEndsAt(profile);
      return endsAt !== null && endsAt.getTime() > now.getTime();
    }
    case 'cancelled':
      return !!profile.subscription_expires_at && new Date(profile.subscription_expires_at).getTime() > now.getTime();
    case 'free':
      return false;
  }
}

/**
 * The plan to show: a Trial that's over, or a cancelled Pro whose time is up,
 * reads as Free before the server catches up.
 */
export function effectivePlan(profile: PlanFields, now: Date = new Date()): SubscriptionStatus {
  const status = profile.subscription_status;
  if ((status === 'trial' || status === 'cancelled') && !hasProAccess(profile, now)) return 'free';
  return status;
}

/** Same words as the phone. */
export const PLAN_COPY: Record<SubscriptionStatus, { name: string; detail: string }> = {
  pro: { name: 'Oshi Pro', detail: 'Unlimited saves and categories, priority AI processing.' },
  trial: { name: 'Pro Trial', detail: 'You have every Pro feature until your 7-day trial ends.' },
  cancelled: {
    name: 'Pro (cancelled)',
    detail: 'Pro stays active until the end of your billing period, then you move to Free.',
  },
  free: { name: 'Free', detail: '20 saves a month and 3 custom categories.' },
};

/** Whole days left, rounded up (a few hours left still reads "1 day"); 0 once it's over. */
export function trialDaysLeft(endsAt: Date, now: Date = new Date()): number {
  return Math.max(0, Math.ceil((endsAt.getTime() - now.getTime()) / DAY_MS));
}

export function formatDate(iso: string | Date): string {
  return new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
}

/** The line under the plan's name that changes with time. */
export function planStatusLine(profile: Profile, now: Date = new Date()): string | null {
  switch (effectivePlan(profile, now)) {
    case 'trial': {
      // effectivePlan reads a Trial that's over as Free, so at least 1 day is left here.
      const endsAt = trialEndsAt(profile);
      if (!endsAt) return null;
      const days = trialDaysLeft(endsAt, now);
      return `${days === 1 ? '1 day' : `${days} days`} left · ends ${formatDate(endsAt)}`;
    }
    case 'cancelled':
      return profile.subscription_expires_at ? `Pro until ${formatDate(profile.subscription_expires_at)}` : null;
    case 'pro':
      return profile.subscription_expires_at ? `Renews ${formatDate(profile.subscription_expires_at)}` : null;
    case 'free':
      return null;
  }
}

/** Free plan usage: saves this month (phone and web together) and custom Categories. */
export function freeUsage(
  profile: Profile,
  customCategoryCount: number,
): { savesUsed: number; savesLimit: number; categoriesUsed: number; categoriesLimit: number } {
  return {
    savesUsed: Math.min(profile.items_saved_this_month, FREE_MONTHLY_SAVE_LIMIT),
    savesLimit: FREE_MONTHLY_SAVE_LIMIT,
    categoriesUsed: customCategoryCount,
    categoriesLimit: FREE_CUSTOM_CATEGORY_LIMIT,
  };
}

/** "1 June": when the monthly count starts again. */
export function nextMonthlyReset(now: Date = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString([], { day: 'numeric', month: 'long' });
}
