import type { NavigatorScreenParams } from '@react-navigation/native';

import type { PaywallTrigger } from '../services/paywall';

// Param lists are `type` aliases, not `interface`s: React Navigation v7's
// ParamListBase constraint requires an implicit index signature, which TS
// grants to object type aliases but never to interfaces.

// ─────────────────────────────────────────────────────────────────────────────
// Auth Stack
// Screens shown when no Supabase session exists.
// PRD §3.5.1 — onboarding flow order: Onboarding → account creation → etc.
// ─────────────────────────────────────────────────────────────────────────────
export type AuthStackParamList = {
  Onboarding: undefined;
  Login: undefined;
  Signup: undefined;
  ForgotPassword: undefined;
  /** token comes from oshi://auth/reset?token=[token] deep link (PRD §4) */
  ResetPassword: { token: string };
}

// ─────────────────────────────────────────────────────────────────────────────
// Library nested stack
// Allows deep-linking to a specific category tab via oshi://library/:categorySlug
// ─────────────────────────────────────────────────────────────────────────────
export type LibraryStackParamList = {
  /**
   * categorySlug matches the slug format from PRD §4:
   * lowercase, hyphenated — e.g. 'business', 'travel', 'learning'
   */
  LibraryHome: { categorySlug?: string } | undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// Settings nested stack
// Allows deep-linking directly to sub-screens via oshi://settings/reminders
// and oshi://settings/subscription (PRD §4)
// ─────────────────────────────────────────────────────────────────────────────
export type SettingsStackParamList = {
  SettingsHome: undefined;
  Profile: undefined;
  /** Deep link: oshi://settings/reminders */
  Reminders: undefined;
  /** Deep link: oshi://settings/subscription */
  Subscription: undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Bottom Tab Navigator
// Three tabs: Library, Search, Settings (PRD §5.1 navigation)
// ─────────────────────────────────────────────────────────────────────────────
export type MainTabParamList = {
  LibraryTab: NavigatorScreenParams<LibraryStackParamList>;
  SearchTab: undefined;
  SettingsTab: NavigatorScreenParams<SettingsStackParamList>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Stack (tabs + modal screens)
// ContentDetail slides up as a modal sheet over the tab bar (PRD §3.6)
// ─────────────────────────────────────────────────────────────────────────────
export type MainStackParamList = {
  MainTabs: NavigatorScreenParams<MainTabParamList>;
  /** Deep link: oshi://save/:saveId (PRD §4) */
  ContentDetail: { saveId: string };
  /** PRD §8.3 — paywall; trigger drives the headline and analytics */
  Paywall: { trigger?: PaywallTrigger } | undefined;
  /** Manual URL save modal — reliable fallback for sharing URLs */
  SaveUrl: { prefillUrl?: string } | undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// Root Stack
// Top-level navigator — conditionally renders Auth or Main based on session.
// ─────────────────────────────────────────────────────────────────────────────
export type RootStackParamList = {
  Auth: NavigatorScreenParams<AuthStackParamList>;
  /** Share sheet + notification steps after signing in to a web-made account (#12) */
  PhoneSetup: undefined;
  Main: NavigatorScreenParams<MainStackParamList>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Global React Navigation type augmentation
// Gives useNavigation() the correct type without explicit generics at every call.
// ─────────────────────────────────────────────────────────────────────────────
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}
