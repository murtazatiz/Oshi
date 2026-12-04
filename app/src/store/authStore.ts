import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { Session, User } from '@supabase/supabase-js';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';
import axios from 'axios';
import { supabase } from '../services/supabase';
import { apiClient, getApiError } from '../services/apiClient';
import analytics from '../services/analytics';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────
export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | undefined;
  subscriptionStatus: 'free' | 'trial' | 'pro' | 'cancelled';
  /**
   * users.subscription_expires_at (ISO). For 'cancelled' it's when Pro ends;
   * read the plan through utils/plan.ts hasProAccess, never the status alone.
   */
  subscriptionExpiresAt?: string;
  /** users.trial_started_at (ISO): a 'trial' has Pro for 7 days from it (utils/plan.ts) */
  trialStartedAt?: string;
  /** The server's last-known Streak (decayed); subscriptionStore holds the live value */
  streakCount: number;
  itemsSavedThisMonth: number;
  /** users.timezone; the app keeps it in step with the device (services/presence.ts) */
  timezone?: string;
  /** Whether any phone ever registered a push token for this account (#12) */
  hasPushToken?: boolean;
  notificationPermission?: 'not_asked' | 'granted' | 'denied';
  /** users.reminder_time, in UTC ("19:00:00+00"); ReminderSettings shows it in local time */
  reminderTime?: string;
  /** users.reminder_days ('sun'…'sat') */
  reminderDays?: string[];
  morningDigest?: boolean;
  /** users.analytics_opt_out, the account's choice; App.tsx keeps the device's in step (#26) */
  analyticsOptOut?: boolean;
}

/** Outcome of a completed Google sign-in; null from signInWithGoogle means the user backed out. */
export interface SocialSignInResult {
  /** True on the account's first sign-in — the server just set it up (ADR-0026) */
  isNewAccount: boolean;
}

/** PRD §3.7.5 — the signed-in account is soft-deleted and can still be restored. */
export interface PendingAccountRestore {
  deletedAt: string;
  /** After this the nightly purge removes the account for good */
  purgeAfter: string;
}

interface AuthState {
  user: AuthUser | null;
  /** Set when the account that just signed in is pending deletion */
  pendingAccountRestore: PendingAccountRestore | null;
  /**
   * True right after signing in to an account that has never had a phone
   * (e.g. made on the web app): the share-sheet and notification steps show
   * before the Library (PhoneSetupScreen, #12). Never set by a restored session.
   */
  needsPhoneSetup: boolean;
  session: Session | null;
  isLoading: boolean;
  isInitialised: boolean;
  /** Human-readable error message, cleared on next action */
  error: string | null;
  sessionExpiredMessage: string | null;
}

interface SignOutOptions {
  /** True only after deleting the account: also signs out the web app and any other phone. */
  everywhere: boolean;
}

interface AuthActions {
  /** Called once on app open — PRD §3.5.3 */
  initialise: () => Promise<void>;
  signUp: (email: string, password: string, displayName: string) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  /** iOS Apple Sign In via Supabase OAuth — PRD §3.5.1 */
  signInWithApple: () => Promise<void>;
  /** Google Sign In via Supabase OAuth — PRD §3.5.1 */
  signInWithGoogle: () => Promise<SocialSignInResult | null>;
  /**
   * Sign out. `everywhere: false` (Sign out) ends only this phone's session,
   * so the web app stays signed in. `everywhere: true` ends every session for
   * the account and is only for deleting it.
   */
  signOut: (options: SignOutOptions) => Promise<void>;
  /** Undo a pending account deletion (POST /users/me/restore). Throws on failure. */
  restoreAccount: () => Promise<void>;
  /** Keep the account deleted: dismiss the restore prompt and sign out. */
  declineAccountRestore: () => Promise<void>;
  /** The phone setup steps are done (or skipped): go on to the Library. */
  finishPhoneSetup: () => void;
  /**
   * Re-read the account (GET /users/me) and merge it into `user`: Live Sync of
   * Account data (#26), the foreground refresh, and screens that need it fresh.
   * A failed read changes nothing.
   */
  refreshProfile: () => Promise<void>;
  /** This phone just saved these account fields: show them before Live Sync confirms. */
  applyProfileChanges: (changes: Partial<Omit<AuthUser, 'id' | 'email'>>) => void;
  /** Sends reset email via backend POST /auth/reset-password — PRD §3.5.2 */
  sendPasswordReset: (email: string) => Promise<void>;
  /** Updates password using token from deep link — PRD §3.5.2 */
  updatePassword: (token: string, newPassword: string) => Promise<void>;
  clearError: () => void;
  clearSessionExpiredMessage: () => void;
  /** Internal: called by Supabase onAuthStateChange listener */
  _setSession: (session: Session | null) => void;
}

type AuthStore = AuthState & AuthActions;

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────
function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as Record<string, unknown>).message);
  }
  return 'An unexpected error occurred.';
}

/**
 * What to tell someone whose email sign-up failed, in the web sign-up form's
 * words. A failed POST /auth/signup used to show axios's own message
 * ("Request failed with status code 429"). Errors that aren't from the API
 * (e.g. handing the session to Supabase) keep their own message.
 */
function signUpErrorMessage(err: unknown): string {
  if (!axios.isAxiosError(err)) return extractErrorMessage(err);
  if (err.response === undefined) return "Couldn't reach Oshi. Check your connection and try again.";

  const apiError = getApiError(err);
  if (apiError?.code === 'RATE_LIMITED') return 'Too many attempts. Please wait a minute and try again.';
  if (apiError?.statusCode === 409) return 'An account with this email already exists. Sign in instead.';
  if (apiError?.code === 'VALIDATION_ERROR') return 'Check your name, email and password, then try again.';
  // The account was made but no session came back (API contract §2).
  if (apiError && /sign in/i.test(apiError.message)) return 'Your account is ready. Sign in to start.';
  return 'Sign-up failed. Please try again.';
}

interface ProfileResult {
  profile: Partial<AuthUser> | undefined;
  pendingRestore: PendingAccountRestore | null;
  /** The server set the account up on this request (first social sign-in) */
  isNewAccount: boolean;
}

/** The newest refreshProfile; an older read that lands later is dropped. */
let latestProfileRefresh = 0;
/** Counts applyProfileChanges, so a read that started before one doesn't undo it. */
let profileEdits = 0;

/** Where Google sends the browser back to; must be in Supabase's Redirect URLs list. */
const OAUTH_REDIRECT_URL = 'oshi://auth/callback';

/**
 * True while signInWithGoogle is completing a sign-in itself, so the
 * onAuthStateChange listener doesn't load the profile a second time.
 */
let isSocialSignInInFlight = false;

/**
 * Read the parameters Supabase appends to the OAuth redirect: tokens in the
 * #fragment (implicit flow), an auth code in the ?query (PKCE), or an error.
 * Parsed by hand because React Native's URLSearchParams is incomplete.
 */
function parseOAuthRedirect(url: string): Record<string, string> {
  const params: Record<string, string> = {};
  const hashIndex = url.indexOf('#');
  const beforeHash = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? '' : url.slice(hashIndex + 1);
  const queryIndex = beforeHash.indexOf('?');
  const query = queryIndex === -1 ? '' : beforeHash.slice(queryIndex + 1);

  for (const pair of `${query}&${fragment}`.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = decodeURIComponent((eq === -1 ? pair : pair.slice(0, eq)).replace(/\+/g, ' '));
    const value = eq === -1 ? '' : decodeURIComponent(pair.slice(eq + 1).replace(/\+/g, ' '));
    params[key] = value;
  }
  return params;
}

/**
 * Load the backend profile for the signed-in user. Every sign-in path (email,
 * Apple, Google OAuth, session restore) goes through this, so a pending
 * account deletion is detected wherever the user comes back in.
 */
async function fetchProfile(): Promise<ProfileResult> {
  try {
    const res = await apiClient.get<{
      display_name: string;
      avatar_url?: string;
      subscription_status: AuthUser['subscriptionStatus'];
      subscription_expires_at?: string;
      trial_started_at?: string | null;
      streak_count: number;
      items_saved_this_month: number;
      timezone?: string;
      has_push_token?: boolean;
      notification_permission?: AuthUser['notificationPermission'];
      reminder_time?: string | null;
      reminder_days?: string[] | null;
      morning_digest?: boolean;
      analytics_opt_out?: boolean;
      account_deleted_at?: string;
      purge_after?: string;
      just_created?: boolean;
    }>('/users/me');
    const d = res.data;
    return {
      profile: {
        displayName: d.display_name,
        avatarUrl: d.avatar_url,
        subscriptionStatus: d.subscription_status,
        // Always set (undefined when absent): Live Sync merges this over the
        // old profile, and a cleared expiry mustn't leave the old date behind.
        subscriptionExpiresAt: d.subscription_expires_at,
        trialStartedAt: d.trial_started_at ?? undefined,
        streakCount: d.streak_count,
        itemsSavedThisMonth: d.items_saved_this_month,
        ...(d.timezone ? { timezone: d.timezone } : {}),
        ...(typeof d.has_push_token === 'boolean' ? { hasPushToken: d.has_push_token } : {}),
        ...(d.notification_permission ? { notificationPermission: d.notification_permission } : {}),
        ...(d.reminder_time ? { reminderTime: d.reminder_time } : {}),
        ...(Array.isArray(d.reminder_days) ? { reminderDays: d.reminder_days } : {}),
        ...(typeof d.morning_digest === 'boolean' ? { morningDigest: d.morning_digest } : {}),
        ...(typeof d.analytics_opt_out === 'boolean' ? { analyticsOptOut: d.analytics_opt_out } : {}),
      },
      pendingRestore:
        d.account_deleted_at && d.purge_after
          ? { deletedAt: d.account_deleted_at, purgeAfter: d.purge_after }
          : null,
      isNewAccount: d.just_created === true,
    };
  } catch {
    // Profile fetch failed — proceed with minimal user data from the JWT
    return { profile: undefined, pendingRestore: null, isNewAccount: false };
  }
}

/**
 * The user for a refreshed session: keep the profile already loaded for the
 * same account. Rebuilding from the JWT alone reset subscriptionStatus to its
 * 'trial' default on every hourly token refresh, so free users looked Pro.
 */
function userForSession(session: Session, current: AuthUser | null): AuthUser {
  if (current && current.id === session.user.id) {
    return { ...current, email: session.user.email ?? current.email };
  }
  return mapUser(session.user);
}

// Map Supabase user + backend profile into our AuthUser shape
function mapUser(supabaseUser: User, profile?: Partial<AuthUser>): AuthUser {
  return {
    id: supabaseUser.id,
    email: supabaseUser.email ?? '',
    displayName:
      profile?.displayName ??
      (supabaseUser.user_metadata?.display_name as string | undefined) ??
      '',
    avatarUrl:
      profile?.avatarUrl ??
      (supabaseUser.user_metadata?.avatar_url as string | undefined),
    subscriptionStatus: profile?.subscriptionStatus ?? 'trial',
    ...(profile?.subscriptionExpiresAt ? { subscriptionExpiresAt: profile.subscriptionExpiresAt } : {}),
    ...(profile?.trialStartedAt ? { trialStartedAt: profile.trialStartedAt } : {}),
    streakCount: profile?.streakCount ?? 0,
    itemsSavedThisMonth: profile?.itemsSavedThisMonth ?? 0,
    ...(profile?.timezone ? { timezone: profile.timezone } : {}),
    ...(profile?.hasPushToken !== undefined ? { hasPushToken: profile.hasPushToken } : {}),
    ...(profile?.notificationPermission ? { notificationPermission: profile.notificationPermission } : {}),
    ...(profile?.reminderTime ? { reminderTime: profile.reminderTime } : {}),
    ...(profile?.reminderDays ? { reminderDays: profile.reminderDays } : {}),
    ...(profile?.morningDigest !== undefined ? { morningDigest: profile.morningDigest } : {}),
    ...(profile?.analyticsOptOut !== undefined ? { analyticsOptOut: profile.analyticsOptOut } : {}),
  };
}

/**
 * Whether a sign-in should show the phone setup steps (#12): the account has
 * never registered a push token (it was made on the web, or never got past
 * notifications) and the person hasn't already said no to notifications.
 * Unknown (profile didn't load) means no, so the Library is never blocked.
 */
function needsPhoneSetupFor(profile: Partial<AuthUser> | undefined): boolean {
  return profile?.hasPushToken === false && profile.notificationPermission !== 'denied';
}

// ─────────────────────────────────────────────────────────────────────────────
// Store
// ─────────────────────────────────────────────────────────────────────────────
export const useAuthStore = create<AuthStore>((set, get) => ({
  // ── State ──
  user: null,
  session: null,
  isLoading: false,
  isInitialised: false,
  error: null,
  sessionExpiredMessage: null,
  pendingAccountRestore: null,
  needsPhoneSetup: false,

  // ── Actions ──

  /**
   * Restores session from SecureStore on app open.
   * Subscribes to auth state changes for the lifetime of the app.
   * PRD §3.5.3
   */
  async initialise(): Promise<void> {
    set({ isLoading: true });

    try {
      const { data } = await supabase.auth.getSession();
      const session = data.session;

      if (session) {
        const { profile, pendingRestore } = await fetchProfile();
        set({
          session,
          user: mapUser(session.user, profile),
          pendingAccountRestore: pendingRestore,
        });
      }
    } catch {
      // Could not restore session — user will see onboarding
    } finally {
      set({ isLoading: false, isInitialised: true });
    }

    // Keep session in sync with Supabase events
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        set({
          user: null,
          session: null,
          needsPhoneSetup: false,
          // Preserve the expired message so LoginScreen can show it
          sessionExpiredMessage: get().sessionExpiredMessage,
        });
      } else if (
        event === 'SIGNED_IN' &&
        session &&
        !isSocialSignInInFlight &&
        get().user?.id !== session.user.id
      ) {
        // A new account signed in through a path that didn't load the profile itself
        void fetchProfile().then(({ profile, pendingRestore }) => {
          set({ session, user: mapUser(session.user, profile), pendingAccountRestore: pendingRestore });
        });
      } else if (session) {
        // Token refresh etc. — same account, keep its loaded profile
        set({ session, user: userForSession(session, get().user) });
      }
    });
  },

  /**
   * Email sign up — calls backend POST /auth/signup.
   * Backend creates Supabase user + 11 default categories + sets trial_started_at.
   * API contract: { email, password, display_name } → { user, session }
   */
  async signUp(email, password, displayName): Promise<void> {
    set({ isLoading: true, error: null });

    try {
      const res = await apiClient.post<{
        user: { id: string; email: string; display_name: string };
        session: { access_token: string; refresh_token: string };
      }>('/auth/signup', { email, password, display_name: displayName });

      // Set the session returned from the backend into Supabase so the SDK
      // manages token refresh from this point forward
      await supabase.auth.setSession({
        access_token: res.data.session.access_token,
        refresh_token: res.data.session.refresh_token,
      });

      const { data } = await supabase.auth.getSession();
      if (data.session) {
        set({
          session: data.session,
          user: mapUser(data.session.user, {
            displayName: res.data.user.display_name,
            subscriptionStatus: 'trial',
            // The server started the 7-day Trial just now; the profile load confirms it
            trialStartedAt: new Date().toISOString(),
          }),
        });
        analytics.accountCreated('email');
      }
    } catch (err) {
      // Screens show this message (SignupScreen from the store, onboarding
      // in an alert from the thrown error), so both carry the readable one.
      const message = signUpErrorMessage(err);
      set({ error: message });
      throw new Error(message, { cause: err });
    } finally {
      set({ isLoading: false });
    }
  },

  /**
   * Email sign in — calls Supabase directly.
   * Session is persisted to SecureStore via the adapter in services/supabase.ts.
   */
  async signIn(email, password): Promise<void> {
    set({ isLoading: true, error: null, sessionExpiredMessage: null });

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) throw error;
      if (!data.session) throw new Error('Sign in failed — no session returned.');

      const { profile, pendingRestore } = await fetchProfile();
      set({
        session: data.session,
        user: mapUser(data.session.user, profile),
        pendingAccountRestore: pendingRestore,
        needsPhoneSetup: needsPhoneSetupFor(profile),
      });
      analytics.accountSignedIn('email');
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      throw err;
    } finally {
      set({ isLoading: false });
    }
  },

  /**
   * Apple Sign In — iOS only.
   * Gets Apple credential → sends idToken to Supabase signInWithIdToken.
   * PRD §3.5.1 — social auth via Supabase OAuth.
   */
  async signInWithApple(): Promise<void> {
    if (Platform.OS !== 'ios') return;

    analytics.socialAuthAttempted('apple');
    set({ isLoading: true, error: null });

    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        ],
      });

      if (!credential.identityToken) {
        throw new Error('Apple Sign In did not return an identity token.');
      }

      const { data, error } = await supabase.auth.signInWithIdToken({
        provider: 'apple',
        token: credential.identityToken,
      });

      if (error) throw error;
      if (!data.session) throw new Error('Apple Sign In — no session returned.');

      const { profile, pendingRestore } = await fetchProfile();
      set({
        session: data.session,
        user: mapUser(data.session.user, profile),
        pendingAccountRestore: pendingRestore,
        needsPhoneSetup: needsPhoneSetupFor(profile),
      });
      analytics.accountSignedIn('apple');
    } catch (err) {
      // User cancelled Apple Sign In — do not show an error
      const code = (err as Record<string, unknown>).code;
      if (code !== 'ERR_REQUEST_CANCELED') {
        set({ error: extractErrorMessage(err) });
      }
      throw err;
    } finally {
      set({ isLoading: false });
    }
  },

  /**
   * Google Sign In via Supabase OAuth (PRD §3.5.1).
   * Supabase returns Google's sign-in URL; on a phone nothing opens it for us,
   * so expo-web-browser shows it in an auth session that closes when Google
   * redirects to oshi://auth/callback. The tokens in that redirect become the
   * Supabase session, then the profile load sets up the Oshi account on a
   * first sign-in (ADR-0026). Resolves null if the user backs out.
   */
  async signInWithGoogle(): Promise<SocialSignInResult | null> {
    analytics.socialAuthAttempted('google');
    set({ isLoading: true, error: null });
    isSocialSignInInFlight = true;

    try {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: OAUTH_REDIRECT_URL, skipBrowserRedirect: true },
      });
      if (error) throw error;
      if (!data.url) throw new Error('Google sign-in could not start. Please try again.');

      const result = await WebBrowser.openAuthSessionAsync(data.url, OAUTH_REDIRECT_URL);
      if (result.type !== 'success') return null;

      const params = parseOAuthRedirect(result.url);
      const redirectError = params['error_description'] ?? params['error'];
      if (redirectError) throw new Error(redirectError);

      const accessToken = params['access_token'];
      const refreshToken = params['refresh_token'];
      const authCode = params['code'];
      let session: Session | null = null;

      if (accessToken && refreshToken) {
        const { data: sessionData, error: sessionError } = await supabase.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken,
        });
        if (sessionError) throw sessionError;
        session = sessionData.session;
      } else if (authCode) {
        const { data: sessionData, error: sessionError } =
          await supabase.auth.exchangeCodeForSession(authCode);
        if (sessionError) throw sessionError;
        session = sessionData.session;
      }
      if (!session) throw new Error('Google sign-in did not return a session. Please try again.');

      const { profile, pendingRestore, isNewAccount } = await fetchProfile();
      set({
        session,
        user: mapUser(session.user, profile),
        pendingAccountRestore: pendingRestore,
        // A new account carries on through onboarding, which has both steps
        needsPhoneSetup: !isNewAccount && needsPhoneSetupFor(profile),
      });
      if (isNewAccount) {
        analytics.accountCreated('google');
      } else {
        analytics.accountSignedIn('google');
      }
      return { isNewAccount };
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      throw err;
    } finally {
      isSocialSignInInFlight = false;
      set({ isLoading: false });
    }
  },

  async signOut({ everywhere }): Promise<void> {
    set({ isLoading: true });
    analytics.accountSignedOut();
    try {
      // Supabase's own default is 'global' (every device), which would also
      // sign the person out of the web app. Only account deletion wants that.
      await supabase.auth.signOut({ scope: everywhere ? 'global' : 'local' });
    } finally {
      set({ user: null, session: null, isLoading: false, error: null, pendingAccountRestore: null, needsPhoneSetup: false });
    }
  },

  async restoreAccount(): Promise<void> {
    await apiClient.post('/users/me/restore');
    set({ pendingAccountRestore: null });
  },

  async declineAccountRestore(): Promise<void> {
    set({ pendingAccountRestore: null });
    // This phone only, like the web's "Keep it deleted": asking for the
    // deletion already signed out every device.
    await get().signOut({ everywhere: false });
  },

  finishPhoneSetup(): void {
    set({ needsPhoneSetup: false });
  },

  async refreshProfile(): Promise<void> {
    const userId = get().user?.id;
    if (!userId) return;
    const ticket = ++latestProfileRefresh;
    const editsBefore = profileEdits;
    const { profile, pendingRestore } = await fetchProfile();
    const current = get().user;
    // Keep what's newer: a later read is on its way, this phone changed the
    // account meanwhile (that change's own Live Sync update follows), or a
    // different account is signed in now.
    if (!profile || !current || current.id !== userId) return;
    if (ticket !== latestProfileRefresh || profileEdits !== editsBefore) return;
    set({ user: { ...current, ...profile }, pendingAccountRestore: pendingRestore });
  },

  applyProfileChanges(changes): void {
    const current = get().user;
    if (!current) return;
    profileEdits += 1;
    set({ user: { ...current, ...changes } });
  },

  /**
   * Sends password reset email via backend POST /auth/reset-password.
   * API contract: always returns 200 even if email not found (security).
   * PRD §3.5.2
   */
  async sendPasswordReset(email): Promise<void> {
    set({ isLoading: true, error: null });

    try {
      await apiClient.post('/auth/reset-password', { email });
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      throw err;
    } finally {
      set({ isLoading: false });
    }
  },

  /**
   * Updates password using token from oshi://auth/reset?token= deep link.
   * Calls backend POST /auth/update-password.
   * PRD §3.5.2
   */
  async updatePassword(token, newPassword): Promise<void> {
    set({ isLoading: true, error: null });

    try {
      await apiClient.post('/auth/update-password', {
        token,
        new_password: newPassword,
      });
    } catch (err) {
      set({ error: extractErrorMessage(err) });
      throw err;
    } finally {
      set({ isLoading: false });
    }
  },

  clearError(): void {
    set({ error: null });
  },

  clearSessionExpiredMessage(): void {
    set({ sessionExpiredMessage: null });
  },

  _setSession(session): void {
    if (session) {
      set({ session, user: userForSession(session, get().user) });
    } else {
      // 401 unrecoverable — signal the expired message for LoginScreen
      set({
        user: null,
        session: null,
        needsPhoneSetup: false,
        sessionExpiredMessage: 'Your session expired — please sign in again.',
      });
    }
  },
}));

// ─────────────────────────────────────────────────────────────────────────────
// Typed selectors using useShallow to prevent unnecessary re-renders
// PRD cursor rule: always use useShallow for Zustand selectors
// ─────────────────────────────────────────────────────────────────────────────
export function useAuthUser(): AuthUser | null {
  return useAuthStore((s) => s.user);
}

export function useIsAuthenticated(): boolean {
  return useAuthStore((s) => s.session !== null);
}

export function useAuthLoading(): boolean {
  return useAuthStore((s) => s.isLoading);
}

export function useAuthError(): string | null {
  return useAuthStore((s) => s.error);
}

export function useAuthActions() {
  return useAuthStore(
    useShallow((s) => ({
      signIn: s.signIn,
      signUp: s.signUp,
      signOut: s.signOut,
      signInWithApple: s.signInWithApple,
      signInWithGoogle: s.signInWithGoogle,
      sendPasswordReset: s.sendPasswordReset,
      updatePassword: s.updatePassword,
      clearError: s.clearError,
    })),
  );
}
