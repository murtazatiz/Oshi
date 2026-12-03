/**
 * subscriptionStore — Zustand store for RevenueCat subscription state
 *
 * Manages:
 *   • Whether the user holds the 'pro' entitlement
 *   • Available packages (monthly / annual) for the paywall
 *   • Purchase and restore flows
 *   • Streak data + milestone celebrations
 *   • Downgrade banner visibility (§3.7.4)
 *   • Trial expiry banner flag (§3.4.3)
 */
import { create } from 'zustand';
import analytics from '../services/analytics';
import type { PurchasesPackage } from 'react-native-purchases';
import * as Haptics from 'expo-haptics';
import {
  ENTITLEMENT_ID,
  getCustomerInfo,
  getOfferings,
  purchasePackage,
  restorePurchases,
} from '../services/purchases';
import { apiClient } from '../services/apiClient';
import { hasProAccess } from '../utils/plan';
import type { AuthUser } from './authStore';

// PRD §3.4.4 — milestone thresholds
export const STREAK_MILESTONES = [3, 7, 14, 30, 60, 100] as const;

export interface SubscriptionState {
  isPro: boolean;
  isTrial: boolean;
  packages: PurchasesPackage[];
  isLoading: boolean;
  error: string | null;

  /** Streak counter — mirrors users.streak_count from the server */
  streakCount: number;
  /** When non-null, the milestone celebration modal should display */
  activeMilestone: number | null;

  // NOTE: trial-expiry banner state lives in savesStore
  // (trialExpiryBannerDue/trialBannerDismissed, rendered by HomeScreen).
  // A duplicate copy here — plus never-rendered downgrade-banner flags
  // (PRD §3.7.4, unimplemented) — was removed 2026-09-18.
}

interface SubscriptionActions {
  /** Fetch entitlement status + offerings from RevenueCat */
  refresh: () => Promise<void>;

  /** Purchase a package, fire success haptic, update authStore */
  purchase: (pkg: PurchasesPackage) => Promise<boolean>;

  /** Restore previous purchases */
  restore: () => Promise<boolean>;

  /** Show the server's Streak (profile load); never celebrates */
  setStreak: (count: number) => void;

  /**
   * Show the Streak an 'opened' signal returned (ADR-0029), and celebrate when
   * this open moved it onto a milestone (3, 7, 14, 30, 60, 100). `isNewDay` is
   * the server's streak_new_day: only the day's first open counts, so a
   * milestone reached on the web isn't celebrated again here (#23).
   */
  applyStreakFromSignal: (count: number, isNewDay?: boolean) => void;

  /** Clear the active milestone after celebration animation */
  clearMilestone: () => void;

  /** Set entitlement flags from GET /users/me response (utils/plan.ts rule) */
  setServerFlags: (flags: Pick<AuthUser, 'subscriptionStatus' | 'subscriptionExpiresAt'>) => void;
}

export const useSubscriptionStore = create<SubscriptionState & SubscriptionActions>(
  (set, get) => ({
    isPro: false,
    isTrial: false,
    packages: [],
    isLoading: false,
    error: null,
    streakCount: 0,
    activeMilestone: null,

    refresh: async () => {
      set({ isLoading: true, error: null });
      try {
        const [info, pkgs] = await Promise.all([
          getCustomerInfo(),
          getOfferings(),
        ]);
        const isPro = info.entitlements.active[ENTITLEMENT_ID] !== undefined;
        set({ isPro, packages: pkgs, isLoading: false });
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : 'Could not load subscription info.';
        set({ error: msg, isLoading: false });
      }
    },

    purchase: async (pkg) => {
      set({ isLoading: true, error: null });
      try {
        const info = await purchasePackage(pkg);
        const isPro = info.entitlements.active[ENTITLEMENT_ID] !== undefined;

        // PRD: NotificationFeedbackType.Success on purchase complete
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

        set({ isPro, isLoading: false });
        return isPro;
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : 'Purchase failed.';
        set({ error: msg, isLoading: false });
        return false;
      }
    },

    restore: async () => {
      set({ isLoading: true, error: null });
      try {
        const info = await restorePurchases();
        const isPro = info.entitlements.active[ENTITLEMENT_ID] !== undefined;
        set({ isPro, isLoading: false });
        return isPro;
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : 'Could not restore purchases.';
        set({ error: msg, isLoading: false });
        return false;
      }
    },

    setStreak: (count) => {
      const previous = get().streakCount;
      set({ streakCount: count });
      // Hard reset (Duolingo-style): the server's count fell below what we had
      if (previous > 1 && count < previous) analytics.streakReset(previous);
    },

    applyStreakFromSignal: (count, isNewDay) => {
      const previous = get().streakCount;
      get().setStreak(count);
      // A server without streak_new_day: fall back to "it went up here".
      const isReachedHere = isNewDay ?? count > previous;
      if (isReachedHere && (STREAK_MILESTONES as readonly number[]).includes(count)) {
        set({ activeMilestone: count });
        // PRD §3.4.4 — NotificationFeedbackType.Success on milestone
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
    },

    clearMilestone: () => set({ activeMilestone: null }),

    setServerFlags: (flags) => {
      // A cancelled Pro keeps Pro until it expires (PRD §3.7.4)
      set({ isPro: hasProAccess(flags), isTrial: flags.subscriptionStatus === 'trial' });
    },
  }),
);
