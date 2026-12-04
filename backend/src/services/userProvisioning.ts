import { Prisma } from '@prisma/client';

import { prisma } from '../lib/prisma';
import { DEFAULT_CATEGORIES } from '../constants/defaultCategories';
import { TRIAL_DURATION_MS } from './planAccess';
import { Sentry } from './sentry';
import { scheduleTrialNotifications } from './trial';

// ─────────────────────────────────────────────────────────────────────────────
// Oshi account provisioning — one place every sign-up path goes through.
//
// Email sign-up (POST /auth/signup) creates the Supabase auth user itself and
// provisions straight away. Social sign-in (Google OAuth, Apple) creates the
// auth user inside Supabase, so the backend first sees it on the app's first
// GET /users/me and provisions there (ADR-0026). Either way the account gets
// the same public.users row, 11 default categories and 7-day trial (PRD §3.2.1).
// The Trial's end-warning and end-day notifications are scheduled here too
// (PRD §3.4.3); when it's over, the trial-end cron moves the account to Free.
// ─────────────────────────────────────────────────────────────────────────────

export interface NewAccount {
  /** Supabase Auth user id — public.users.id is the same UUID */
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string;
}

/**
 * Create the user row and default categories atomically.
 * Returns false when the row already exists (e.g. the app's sign-in flow and
 * its auth listener both reached GET /users/me at once) — callers treat that
 * as "already provisioned", never as an error.
 */
export async function provisionUser(account: NewAccount): Promise<boolean> {
  const trialStartedAt = new Date();
  try {
    await prisma.$transaction(async (tx) => {
      await tx.user.create({
        data: {
          id: account.id,
          email: account.email,
          displayName: account.displayName,
          ...(account.avatarUrl !== undefined ? { avatarUrl: account.avatarUrl } : {}),
          subscriptionStatus: 'trial',
          trialStartedAt,
          // TIMETZ column — must be supplied as a plain string in HH:MM:SS+00 format.
          // Prisma maps this to a String field; omitting it causes Postgres to reject
          // the implicit default cast and throw "time out of range".
          // reminderLocalTime stays NULL: the zone isn't known yet (timezone is the
          // "UTC" default), so this fires at 19:00 UTC until the device reports its
          // zone or the app stores the person's own time (ADR-0032).
          reminderTime: '19:00:00',
        },
      });

      await tx.category.createMany({
        data: DEFAULT_CATEGORIES.map((cat) => ({
          userId: account.id,
          name: cat.name,
          emoji: cat.emoji,
          sortOrder: cat.sortOrder,
          isSystemDefault: cat.isSystemDefault,
        })),
      });
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return false;
    }
    throw err;
  }

  // Best effort: the account exists either way. Without these the Trial still
  // ends on time; only its two notifications are missed.
  try {
    await scheduleTrialNotifications(
      account.id,
      new Date(trialStartedAt.getTime() + TRIAL_DURATION_MS),
    );
  } catch (err) {
    console.error('[provisioning] Could not schedule the Trial notifications:', err);
    Sentry.captureException(err, { extra: { userId: account.id } });
  }
  return true;
}

function stringField(metadata: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = metadata[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return undefined;
}

/**
 * Build a NewAccount from a Supabase auth user. Google puts the person's name
 * in `full_name`/`name` and their photo in `avatar_url`/`picture`; email
 * sign-up stores `display_name`. Falls back to the email's local part.
 */
export function accountFromAuthUser(authUser: {
  id: string;
  email?: string | undefined;
  user_metadata?: Record<string, unknown> | undefined;
}): NewAccount {
  const metadata = authUser.user_metadata ?? {};
  const email = authUser.email ?? '';
  const displayName =
    stringField(metadata, 'display_name', 'full_name', 'name') ??
    (email.split('@')[0] || 'Oshi user');
  const avatarUrl = stringField(metadata, 'avatar_url', 'picture');

  return {
    id: authUser.id,
    email,
    displayName: displayName.slice(0, 100),
    ...(avatarUrl !== undefined ? { avatarUrl } : {}),
  };
}
