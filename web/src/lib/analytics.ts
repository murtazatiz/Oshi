'use client';

/**
 * Usage analytics for the web app (#21), sent to the same PostHog project as
 * the phone app and the server, with the same event names (the analytics plan;
 * app/src/services/analytics.ts). Call sites use the typed helpers on
 * `analytics`, never PostHog directly.
 *
 * Privacy (ADR-0024, analytics plan §1):
 * - Nothing is sent until the account's choice is known: events wait in memory
 *   until the profile loads. If the account has analytics off, they're dropped,
 *   and PostHog's code is never even downloaded in this browser.
 * - Turning analytics off in Settings (here or on the phone, once the profile
 *   reloads) stops events straight away.
 * - No personal information: no emails, names, links or note text. Only ids,
 *   counts and choices. Every address PostHog adds on its own loses its query
 *   and #fragment (the forgot-password page carries an email in its query).
 * - No automatic capture: no clicks, page views, recordings or surveys.
 *
 * Every event carries `source: 'web'` (the server's carry `source: 'server'`).
 * `platform` is 'web' too, except on Save events, where it is the Save's
 * platform, as on the phone.
 *
 * With no NEXT_PUBLIC_POSTHOG_API_KEY (local work, tests) it does nothing.
 */
import type { CaptureResult, PostHog, Properties } from 'posthog-js';
import type { Profile } from './types';

type Consent = 'unknown' | 'granted' | 'denied';
type EventProps = Record<string, string | number | boolean>;
type QueuedEvent = { event: AnalyticsEvent; properties: EventProps; at: Date };

/** Events kept until PostHog is ready (or the choice is known); more are dropped. */
const MAX_QUEUED = 50;

let consent: Consent = 'unknown';
/** PostHog, once loaded and started. It's only loaded for an account that allows analytics. */
let client: PostHog | null = null;
let loading: Promise<PostHog | null> | null = null;
/** The newest profile that allows analytics: what a finished load applies. */
let grantedProfile: Profile | null = null;
let accountId: string | null = null;
let queued: QueuedEvent[] = [];

function apiKey(): string {
  return process.env.NEXT_PUBLIC_POSTHOG_API_KEY?.trim() ?? '';
}

/** An address without its query or #fragment, which can hold personal details. */
export function withoutQuery(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return value.split(/[?#]/)[0] ?? value;
  }
}

function scrubUrls(props: Properties | undefined): void {
  if (!props) return;
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === 'string' && /^https?:\/\//i.test(value)) props[key] = withoutQuery(value);
  }
}

/** PostHog's last step before sending: strip queries and fragments from every address. */
function scrubEvent(event: CaptureResult | null): CaptureResult | null {
  if (!event) return null;
  scrubUrls(event.properties);
  scrubUrls(event.$set);
  scrubUrls(event.$set_once);
  return event;
}

/** Load PostHog's code (only now: nobody else downloads it) and start it, once. */
function loadPostHog(): Promise<PostHog | null> {
  loading ??= import('posthog-js')
    .then(({ default: posthog }) => {
      posthog.init(apiKey(), {
        api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim() || 'https://us.i.posthog.com',
        person_profiles: 'identified_only',
        // This browser's anonymous id lives in localStorage: no cookie.
        persistence: 'localStorage',
        // Only the events below: nothing captured automatically.
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        rageclick: false,
        capture_dead_clicks: false,
        capture_heatmaps: false,
        capture_performance: false,
        capture_exceptions: false, // Errors go to Sentry
        disable_session_recording: true,
        disable_surveys: true,
        disable_product_tours: true,
        disable_conversations: true,
        disable_web_experiments: true,
        // No feature flags and no extra scripts, so the page's CSP stays tight.
        advanced_disable_flags: true,
        disable_external_dependency_loading: true,
        disable_capture_url_hashes: true,
        respect_dnt: true,
        before_send: scrubEvent,
      });
      client = posthog;
      return posthog;
    })
    .catch(() => null); // Blocked or offline: analytics just stay off.
  return loading;
}

function send(posthog: PostHog, event: AnalyticsEvent, properties: EventProps, at?: Date): void {
  posthog.capture(event, properties, at ? { timestamp: at } : undefined);
}

function applyAccount(posthog: PostHog, profile: Profile): void {
  if (posthog.has_opted_out_capturing()) posthog.opt_in_capturing({ captureEventName: false });
  if (accountId !== profile.id) {
    // Same id as the phone app and the server use, so all three meet on one person.
    posthog.identify(profile.id);
    accountId = profile.id;
  }
  // Registered each time: posthog.reset() at sign-out clears them.
  posthog.register({
    source: 'web',
    platform: 'web',
    app_version: process.env.NEXT_PUBLIC_WEB_RELEASE ?? 'local',
    subscription_status: profile.subscription_status,
  });
  const waiting = queued;
  queued = [];
  for (const item of waiting) send(posthog, item.event, item.properties, item.at);
}

/**
 * Follow the signed-in account (lib/monitoring.ts calls this whenever the
 * profile changes): its id, plan and analytics choice. null = signed out.
 */
export function syncAnalyticsAccount(profile: Profile | null): void {
  if (!profile) {
    if (client && accountId) client.reset();
    accountId = null;
    consent = 'unknown';
    grantedProfile = null;
    queued = [];
    return;
  }

  if (profile.analytics_opt_out === true) {
    if (consent === 'granted' && client) client.opt_out_capturing();
    consent = 'denied';
    grantedProfile = null;
    queued = [];
    return;
  }

  consent = 'granted';
  grantedProfile = profile;
  if (!apiKey() || typeof window === 'undefined') {
    queued = [];
    return;
  }
  if (client) {
    applyAccount(client, profile);
    return;
  }
  void loadPostHog().then((posthog) => {
    if (!posthog) queued = [];
    // Signed out, opted out or another account while loading: the newest wins.
    else if (consent === 'granted' && grantedProfile) applyAccount(posthog, grantedProfile);
  });
}

function track(event: AnalyticsEvent, properties: EventProps = {}): void {
  if (consent === 'denied') return;
  if (consent === 'granted' && client) {
    send(client, event, properties);
    return;
  }
  // The choice isn't known yet, or PostHog is still loading.
  if (apiKey() && queued.length < MAX_QUEUED) queued.push({ event, properties, at: new Date() });
}

/** The web's events: the phone's names, for the things the web can do. */
type AnalyticsEvent =
  | 'account_created'
  | 'account_signed_in'
  | 'account_signed_out'
  | 'save_created'
  | 'save_opened'
  | 'save_marked_done'
  | 'save_skipped'
  | 'save_marked_unread'
  | 'save_deleted'
  | 'save_retried'
  | 'save_category_changed'
  | 'save_note_added'
  | 'save_link_opened'
  | 'save_duplicate_detected'
  | 'save_limit_reached'
  | 'library_viewed'
  | 'library_search_performed'
  | 'library_sort_changed'
  | 'library_view_mode_toggled'
  | 'library_category_tab_changed'
  | 'library_multi_select_activated'
  | 'library_bulk_action_performed'
  | 'undo_action_used'
  | 'streak_milestone_reached'
  | 'streak_reset'
  | 'paywall_viewed'
  | 'settings_analytics_opted_in'
  | 'settings_reminder_saved'
  | 'settings_category_created'
  | 'settings_category_deleted'
  | 'settings_category_renamed'
  | 'settings_category_reordered'
  | 'settings_avatar_uploaded'
  | 'settings_display_name_changed'
  | 'account_deletion_started'
  | 'account_deletion_confirmed'
  | 'account_restored'
  | 'onboarding_started'
  | 'onboarding_step_completed'
  | 'onboarding_skipped'
  | 'onboarding_completed'
  | 'notification_reminder_set';

/** Why the web showed what Pro unlocks (the phone's paywall triggers). */
export type PaywallTrigger = 'save_limit' | 'category_limit';

const analytics = {
  accountCreated: () => track('account_created', { method: 'email' }),
  accountSignedIn: () => track('account_signed_in', { method: 'email' }),
  accountSignedOut: () => track('account_signed_out'),

  saveCreated: (platform: string) => track('save_created', { platform, source_app: 'web' }),
  saveOpened: (props: { save_id: string; platform: string; content_type?: string }) =>
    track('save_opened', { ...props }),
  saveStatusChanged: (saveId: string, status: 'done' | 'skipped' | 'unread') =>
    track(status === 'done' ? 'save_marked_done' : status === 'skipped' ? 'save_skipped' : 'save_marked_unread', {
      save_id: saveId,
      via: 'button',
    }),
  saveDeleted: (saveId: string) => track('save_deleted', { save_id: saveId, via: 'menu' }),
  saveRetried: (saveId: string) => track('save_retried', { save_id: saveId }),
  saveCategoryChanged: (saveId: string, newCategory: string) =>
    track('save_category_changed', { save_id: saveId, new_category: newCategory }),
  saveNoteAdded: (saveId: string) => track('save_note_added', { save_id: saveId }),
  saveLinkOpened: (saveId: string, platform: string) => track('save_link_opened', { save_id: saveId, platform }),
  // The platform only: a saved address can be private.
  saveDuplicateDetected: (platform: string) => track('save_duplicate_detected', { platform }),
  saveLimitReached: (count: number) => track('save_limit_reached', { count }),

  libraryViewed: (saveCount: number) => track('library_viewed', { save_count: saveCount }),
  librarySearchPerformed: (queryLength: number, resultCount: number) =>
    track('library_search_performed', { query_length: queryLength, result_count: resultCount }),
  librarySortChanged: (sort: string) => track('library_sort_changed', { sort }),
  libraryViewModeToggled: (mode: 'grid' | 'list') => track('library_view_mode_toggled', { mode }),
  libraryCategoryTabChanged: (category: string) => track('library_category_tab_changed', { category }),
  libraryMultiSelectActivated: () => track('library_multi_select_activated'),
  /** The phone's action names: done, skip, move, delete (#22). */
  libraryBulkActionPerformed: (action: 'done' | 'skip' | 'unread' | 'move' | 'delete', count: number) =>
    track('library_bulk_action_performed', { action, count }),
  undoActionUsed: (action: 'delete' | 'status' | 'move') => track('undo_action_used', { action }),

  // Streak (#23)
  streakMilestoneReached: (days: number) => track('streak_milestone_reached', { days }),
  streakReset: (previousStreak: number) => track('streak_reset', { previous_streak: previousStreak }),

  paywallViewed: (trigger: PaywallTrigger) => track('paywall_viewed', { trigger }),

  settingsAnalyticsOptedIn: () => track('settings_analytics_opted_in'),
  settingsReminderSaved: (hour: number, daysCount: number) =>
    track('settings_reminder_saved', { hour, days_count: daysCount }),
  settingsCategoryCreated: () => track('settings_category_created'),
  settingsCategoryDeleted: () => track('settings_category_deleted'),
  settingsCategoryRenamed: () => track('settings_category_renamed'),
  settingsCategoryReordered: () => track('settings_category_reordered'),
  settingsAvatarUploaded: () => track('settings_avatar_uploaded'),
  settingsDisplayNameChanged: () => track('settings_display_name_changed'),
  accountDeletionStarted: () => track('account_deletion_started'),
  accountDeletionConfirmed: () => track('account_deletion_confirmed'),
  accountRestored: () => track('account_restored'),

  // Onboarding after a web sign-up (#24): the phone's events, with the web's own step numbers.
  onboardingStarted: () => track('onboarding_started'),
  onboardingStepCompleted: (step: number, stepName: string) =>
    track('onboarding_step_completed', { step, step_name: stepName }),
  onboardingSkipped: (fromStep: number) => track('onboarding_skipped', { from_step: fromStep }),
  onboardingCompleted: () => track('onboarding_completed'),
  /** The reminder chosen during onboarding (Settings changes send settings_reminder_saved). */
  notificationReminderSet: (hour: number, daysCount: number) =>
    track('notification_reminder_set', { hour, days_count: daysCount }),
} as const;

export default analytics;
