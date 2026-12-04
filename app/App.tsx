import 'react-native-gesture-handler'; // Must be the very first import — required by RNGH

// Sentry must be initialised before anything else can throw (PRD §5.8)
import { initSentry, setSentryUser, clearSentryUser, wrapWithSentry } from './src/services/errorMonitoring';
initSentry();

import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ShareIntentProvider } from 'expo-share-intent';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useFonts } from 'expo-font';
import { Inter_400Regular, Inter_600SemiBold } from '@expo-google-fonts/inter';
import { Sora_700Bold } from '@expo-google-fonts/sora';

import { ThemeProvider, useTheme } from './src/theme/ThemeContext';
import AppNavigator from './src/navigation/AppNavigator';
import { useAuthStore, type AuthUser } from './src/store/authStore';
import { useSubscriptionStore } from './src/store/subscriptionStore';
import type { PlanFields } from './src/utils/plan';
import { initialisePurchases } from './src/services/purchases';
import {
  initAnalytics,
  isOptedOut,
  optInAnalytics,
  optOutAnalytics,
  setSuperProperties,
  setSubscriptionStatusProperty,
  resetAnalyticsUser,
} from './src/services/analytics';
import { apiClient } from './src/services/apiClient';
import { startPresence } from './src/services/presence';
import MilestoneCelebration from './src/components/MilestoneCelebration';
import { AccountRestorePrompt } from './src/components/AccountRestorePrompt';
import ShareExtensionHandler from './share-extension/ShareExtension';
import { syncSessionToAppGroup } from './src/services/shareExtension';
import ShareHandlerScreen from './src/screens/ShareHandlerScreen';
import {
  startOfflineQueueProcessor,
  stopOfflineQueueProcessor,
  setStatusListener,
  type SyncStatus,
} from './src/services/offlineQueue';

// Initialise PostHog analytics (PRD §5.9) — async, non-blocking
void initAnalytics();

// Keep the native splash up until the theme's fonts are registered, so the
// first frame never renders in a fallback face.
void SplashScreen.preventAutoHideAsync().catch(() => {
  // Already hidden (e.g. fast refresh) — nothing to do
});

/**
 * Font faces registered under the exact family names theme/index.ts uses
 * (PRD §7 typography). The theme named these families from the start, but
 * nothing loaded them, so every screen silently fell back to the system font.
 */
const THEME_FONTS = {
  'Sora-Bold': Sora_700Bold,
  'Inter-SemiBold': Inter_600SemiBold,
  'Inter-Regular': Inter_400Regular,
};

// ─────────────────────────────────────────────────────────────────────────────
// AuthInitialiser — restores session on mount, syncs JWT to App Group
// ─────────────────────────────────────────────────────────────────────────────

/** The fields the plan rule reads (utils/plan.ts), and only those. */
function planFields(user: AuthUser): PlanFields {
  return {
    subscriptionStatus: user.subscriptionStatus,
    ...(user.subscriptionExpiresAt ? { subscriptionExpiresAt: user.subscriptionExpiresAt } : {}),
    ...(user.trialStartedAt ? { trialStartedAt: user.trialStartedAt } : {}),
  };
}

function AuthInitialiser(): null {
  const initialise = useAuthStore((s) => s.initialise);
  const session = useAuthStore((s) => s.session);
  const user = useAuthStore((s) => s.user);
  const refreshSubs = useSubscriptionStore((s) => s.refresh);
  const setServerFlags = useSubscriptionStore((s) => s.setServerFlags);
  const setStreak = useSubscriptionStore((s) => s.setStreak);

  useEffect(() => {
    void initialise();
  }, [initialise]);

  // The analytics choice is Account data (#26, ADR-0024). At the first look
  // at an account, opting out wins: a device opt-out the server hasn't heard
  // of (made offline, or before the setting synced) is re-sent, and an account
  // opt-out (made in the web app) turns this device's tracking off. After
  // that, a change to the account's choice is followed both ways, live.
  const lastServerOptOut = useRef<{ userId: string; isOptedOut: boolean } | null>(null);
  useEffect(() => {
    if (!user) {
      lastServerOptOut.current = null;
      return;
    }
    const serverOptOut = user.analyticsOptOut;
    const previous = lastServerOptOut.current;
    if (serverOptOut !== undefined) lastServerOptOut.current = { userId: user.id, isOptedOut: serverOptOut };
    if (serverOptOut !== undefined && previous?.userId === user.id) {
      if (previous.isOptedOut !== serverOptOut) void (serverOptOut ? optOutAnalytics() : optInAnalytics());
      return;
    }
    void isOptedOut().then((isDeviceOptedOut) => {
      if (isDeviceOptedOut && serverOptOut !== true) {
        void apiClient.patch('/users/me', { analytics_opt_out: true }).catch(() => {});
      } else if (!isDeviceOptedOut && serverOptOut === true) {
        void optOutAnalytics();
      }
    });
  }, [user?.id, user?.analyticsOptOut]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync JWT to App Group whenever the session changes so the iOS Share
  // Extension always has a valid token (PRD §3.1.3)
  useEffect(() => {
    void syncSessionToAppGroup();
  }, [session]);

  // Initialise RevenueCat + sync subscription state + Sentry/PostHog user context
  useEffect(() => {
    if (!user) {
      // User signed out — clear monitoring context
      clearSentryUser();
      resetAnalyticsUser();
      return;
    }

    // PRD §5.8: Sentry.setUser({ id: user.id }) — no PII
    setSentryUser(user.id);

    // PRD §5.9: PostHog super properties
    setSuperProperties({
      userId: user.id,
      subscriptionStatus: user.subscriptionStatus,
      createdAt: new Date().toISOString(), // best-effort; authStore doesn't expose createdAt
    });

    void (async () => {
      try {
        await initialisePurchases(user.id);
        await refreshSubs();
      } catch {
        // RevenueCat may not be available in Expo Go — non-fatal
      }
      // The plan as it is now: Live Sync may have changed it while RevenueCat loaded
      const latest = useAuthStore.getState().user;
      setServerFlags(planFields(latest?.id === user.id ? latest : user));
    })();
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The plan can change while the app is open (Pro bought in the web app, a
  // Trial ending): Live Sync brings the new one (#26) and Pro features follow.
  const knownPlan = useRef<{ userId: string; status: string; plan: string } | null>(null);
  useEffect(() => {
    if (!user) {
      knownPlan.current = null;
      return;
    }
    const previous = knownPlan.current;
    // The status and both dates: a Trial's end moving counts as a change too.
    const plan = [user.subscriptionStatus, user.subscriptionExpiresAt, user.trialStartedAt].join('|');
    knownPlan.current = { userId: user.id, status: user.subscriptionStatus, plan };
    // The first look is the sign-in effect's, after RevenueCat has loaded.
    if (previous?.userId !== user.id || previous.plan === plan) return;
    setServerFlags(planFields(user));
    if (previous.status !== user.subscriptionStatus) {
      setSubscriptionStatusProperty(user.subscriptionStatus);
    }
  }, [user?.id, user?.subscriptionStatus, user?.subscriptionExpiresAt, user?.trialStartedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // The flame counter shows the server's Streak (ADR-0029). A profile load
  // never celebrates; only an 'opened' signal crossing a milestone does
  // (ContentDetailScreen), so reopening the app at 7 days doesn't replay it.
  useEffect(() => {
    if (user) setStreak(user.streakCount);
  }, [user?.id, user?.streakCount]); // eslint-disable-line react-hooks/exhaustive-deps

  // PRD §3.4.2: tell the server Oshi was opened, now and on every return to
  // the foreground (at most every 5 min), so a reminder due within 2 hours is
  // skipped. Each report carries the device's time zone: reminder days, the
  // Streak and the Morning Digest's 08:00 follow users.timezone (first run,
  // travel). A new account signing in starts afresh.
  useEffect(() => {
    if (!user) return;
    const userId = user.id;
    return startPresence({
      onTimeZoneSaved: (zone) => {
        const current = useAuthStore.getState().user;
        if (current?.id === userId && current.timezone !== zone) {
          useAuthStore.getState().applyProfileChanges({ timezone: zone });
        }
      },
    });
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// OfflineQueueBanner — shows sync status from offlineQueue.ts
// ─────────────────────────────────────────────────────────────────────────────

function OfflineQueueBanner(): React.JSX.Element | null {
  const { colors, theme } = useTheme();
  const [status, setStatus] = useState<SyncStatus>({ type: 'idle' });

  useEffect(() => {
    setStatusListener(setStatus);
    startOfflineQueueProcessor();
    return () => {
      stopOfflineQueueProcessor();
    };
  }, []);

  if (status.type === 'idle') return null;

  let message: string;
  let bg: string;
  if (status.type === 'syncing') {
    message = `${status.count} save${status.count === 1 ? '' : 's'} syncing…`;
    bg = colors.primary;
  } else if (status.type === 'done') {
    const { result } = status;
    message =
      result.failed === 0
        ? `${result.processed} save${result.processed === 1 ? '' : 's'} synced ✓`
        : `${result.processed} synced, ${result.remaining} still queued`;
    bg = result.failed === 0 ? colors.success : colors.warning;
  } else {
    message = status.message;
    bg = colors.error;
  }

  return (
    <View style={[rootStyles.syncBanner, { backgroundColor: bg, borderRadius: theme.borderRadius.sm }]}>
      <Text style={rootStyles.syncBannerText}>{message}</Text>
    </View>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// App root
// ─────────────────────────────────────────────────────────────────────────────

function AppRoot(): React.JSX.Element | null {
  const [fontsLoaded, fontError] = useFonts(THEME_FONTS);
  const isReady = fontsLoaded || fontError !== null;

  useEffect(() => {
    // On a font error, render anyway with system fonts rather than hang on the splash
    if (isReady) void SplashScreen.hideAsync().catch(() => {});
  }, [isReady]);

  if (!isReady) return null;

  return (
    <ShareIntentProvider>
      <ThemeProvider>
        <StatusBar style="auto" />
        <AuthInitialiser />
        <AppNavigator />
        {/* iOS: processes pending shares from App Group on foreground (PRD §3.1.3) */}
        <ShareExtensionHandler />
        {/* Cross-platform share intent handler — expo-share-intent (PRD §3.1.4) */}
        <ShareHandlerScreen />
        {/* Offline queue sync banner (PRD §3.1.5) */}
        <OfflineQueueBanner />
        {/* PRD §3.4.4 — streak milestone celebration overlay */}
        <MilestoneCelebration />
        {/* PRD §3.7.5 — offer to undo a pending account deletion on sign-in */}
        <AccountRestorePrompt />
      </ThemeProvider>
    </ShareIntentProvider>
  );
}

// Wrap with Sentry error boundary (PRD §5.8)
export default wrapWithSentry(AppRoot);

// ─────────────────────────────────────────────────────────────────────────────
// Root-level styles
// ─────────────────────────────────────────────────────────────────────────────

const rootStyles = StyleSheet.create({
  syncBanner: {
    position: 'absolute',
    top: 54,
    left: 16,
    right: 16,
    paddingHorizontal: 16,
    paddingVertical: 10,
    zIndex: 998,
    elevation: 8,
  },
  syncBannerText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'center',
  },
});
