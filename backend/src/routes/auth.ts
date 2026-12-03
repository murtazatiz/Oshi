/**
 * Auth routes — API Contract §2
 *
 *   POST /auth/signup          — create account, seed categories, return session
 *   POST /auth/signin          — email/password sign-in, return session
 *   POST /auth/signout         — invalidate session (requires auth)
 *   POST /auth/reset-password  — send password reset email (phone or web link)
 *   POST /auth/update-password — set new password with reset token
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';

import { supabaseAdmin, requireAuth } from '../middleware/auth';
import { authSigninLimiter, authSignupLimiter } from '../middleware/rateLimiter';
import { AppError, Errors } from '../middleware/errorHandler';
import { prisma } from '../lib/prisma';
import { provisionUser } from '../services/userProvisioning';

const router = Router();

// ─────────────────────────────────────────────────────────────────────────────
// Validation schemas
// ─────────────────────────────────────────────────────────────────────────────

const SignupSchema = z.object({
  email: z.string().email({ message: 'A valid email is required.' }),
  password: z
    .string()
    .min(8, { message: 'Password must be at least 8 characters.' })
    .regex(/\d/, { message: 'Password must contain at least one number.' }),
  display_name: z.string().min(1).max(100),
});

const SigninSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const ForgotPasswordSchema = z.object({
  email: z.string().email(),
  /** Which app asked (#19). 'web' links to the web app's reset page; anything else to the phone app. */
  app: z.enum(['phone', 'web']).optional(),
});

/** Where the phone app opens a reset link (PRD §4). */
const PHONE_RESET_URL = 'oshi://auth/reset';

/**
 * The web app's reset page (#19): WEB_APP_URL, or else the first address in
 * WEB_APP_ORIGINS (the CORS list the web app already needs), plus
 * /reset-password. Supabase only sends people to addresses in its Redirect
 * URLs list, which docs/DEPLOY_VERCEL.md step 7 covers. Null when neither is set.
 */
function webResetUrl(): string | null {
  const base = (process.env['WEB_APP_URL'] ?? process.env['WEB_APP_ORIGINS']?.split(',')[0] ?? '').trim();
  if (!base) return null;
  try {
    const url = new URL('/reset-password', base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

const ResetPasswordSchema = z.object({
  /** OTP token from the password reset email deep link */
  token: z.string().min(1),
  new_password: z
    .string()
    .min(8, { message: 'Password must be at least 8 characters.' })
    .regex(/\d/, { message: 'Password must contain at least one number.' }),
});

// ─────────────────────────────────────────────────────────────────────────────
// Default categories seeded for every new user — API Contract §2, PRD §5.3
// 11 categories; "Other" is always last and flagged as system default.
// ─────────────────────────────────────────────────────────────────────────────
// The 11 default categories seeded at signup — PRD §3.2.1, shared with the
// AI fallback list via constants/defaultCategories (previously two diverged
// hardcoded lists).

// ─────────────────────────────────────────────────────────────────────────────
// Helper — format a Supabase session into the API contract shape
// ─────────────────────────────────────────────────────────────────────────────
function formatSession(session: {
  access_token: string;
  refresh_token: string;
  expires_at?: number;
}): { access_token: string; refresh_token: string; expires_at: number } {
  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at ?? Math.floor(Date.now() / 1000) + 3600,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /auth/signup
//
// 1. Create Supabase auth user
// 2. Create public.users row (Prisma)
// 3. Seed 11 default categories
// 4. Return user + session
//
// Rate-limited: 5 req/min/IP (authSignupLimiter — PRD §9)
// API Contract §2: 201 on success, 409 if email already registered,
// 429 RATE_LIMITED past the limit.
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/signup',
  authSignupLimiter,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const parsed = SignupSchema.safeParse(req.body);
    if (!parsed.success) {
      next(Errors.validation(parsed.error.flatten()));
      return;
    }

    const { email, password, display_name } = parsed.data;

    try {
      // Step 1: create Supabase auth user
      const { data: authData, error: authError } =
        await supabaseAdmin.auth.admin.createUser({
          email,
          password,
          email_confirm: true, // skip email confirmation for smoother onboarding
          user_metadata: { display_name },
        });

      if (authError) {
        if (
          authError.message.toLowerCase().includes('already registered') ||
          authError.message.toLowerCase().includes('already been registered') ||
          authError.code === 'email_exists'
        ) {
          res.status(409).json({
            error: {
              code: 'VALIDATION_ERROR',
              message: 'An account with this email address already exists.',
              statusCode: 409,
            },
          });
          return;
        }
        throw new AppError('INTERNAL_ERROR', authError.message, 500);
      }

      if (!authData.user) {
        throw Errors.internal('Supabase user creation returned no user object.');
      }

      const userId = authData.user.id;

      // Steps 2–3: public.users row + 11 default categories + trial, atomically
      await provisionUser({ id: userId, email, displayName: display_name });

      // Step 4: create a session — admin.createUser does not return one,
      // so we sign in immediately with the email and password to obtain tokens.
      const { data: sessionData, error: sessionError } =
        await supabaseAdmin.auth.signInWithPassword({ email, password });

      if (sessionError || !sessionData.session) {
        // User created but session failed — still report success; client can sign in
        throw Errors.internal('Account created but session initialisation failed. Please sign in.');
      }

      res.status(201).json({
        user: {
          id: userId,
          email,
          display_name,
          created_at: authData.user.created_at,
        },
        session: formatSession(sessionData.session),
      });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /auth/signin
//
// Rate-limited: 10 req/min/IP (authSigninLimiter — PRD §9)
// API Contract §2: 200 on success, 401 INVALID_CREDENTIALS on failure.
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/signin',
  authSigninLimiter,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const parsed = SigninSchema.safeParse(req.body);
    if (!parsed.success) {
      next(Errors.validation(parsed.error.flatten()));
      return;
    }

    const { email, password } = parsed.data;

    try {
      const { data, error } = await supabaseAdmin.auth.signInWithPassword({
        email,
        password,
      });

      if (error || !data.session) {
        // Do not reveal whether the email exists — generic credential error
        res.status(401).json({
          error: {
            code: 'INVALID_CREDENTIALS',
            message: 'Invalid email or password.',
            statusCode: 401,
          },
        });
        return;
      }

      const user = data.user;

      // Fetch display_name from public.users (may not exist for OAuth users)
      let displayName: string | null = null;
      try {
        const profile = await prisma.user.findUnique({
          where: { id: user.id },
          select: { displayName: true },
        });
        displayName = profile?.displayName ?? null;
      } catch {
        // Non-fatal — return what we have
      }

      res.status(200).json({
        user: {
          id: user.id,
          email: user.email ?? email,
          display_name:
            displayName ??
            (user.user_metadata?.display_name as string | undefined) ??
            '',
          created_at: user.created_at,
        },
        session: formatSession(data.session),
      });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /auth/signout
//
// Requires auth — invalidates the JWT on Supabase's side.
// Client must also clear the token from SecureStore (PRD §3.5.3).
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/signout',
  requireAuth,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // Extract the raw token from the Authorization header
      const token = (req.headers.authorization as string).slice(7);

      // Revoke the specific JWT via the admin API so it can't be reused
      await supabaseAdmin.auth.admin.signOut(token);

      res.status(200).json({ message: 'Signed out successfully.' });
    } catch (err) {
      next(err);
    }
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /auth/reset-password
//
// Sends a password reset email via Supabase (API Contract §2 names this
// endpoint and shape; the token exchange lives at /auth/update-password).
// Always returns 200 regardless of whether the email exists — prevents
// account enumeration (API Contract §2, PRD §9).
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/reset-password',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const parsed = ForgotPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      next(Errors.validation(parsed.error.flatten()));
      return;
    }

    const { email, app } = parsed.data;

    // A reset asked for on the web opens the web app's reset page; one from
    // the phone (which sends no `app`) keeps opening the phone app.
    let redirectTo = PHONE_RESET_URL;
    if (app === 'web') {
      const webUrl = webResetUrl();
      if (webUrl) redirectTo = webUrl;
      else console.warn('[auth] reset-password: no WEB_APP_URL or WEB_APP_ORIGINS; sending the phone link');
    }

    try {
      // Supabase sends a reset email with a link that includes an OTP token.
      await supabaseAdmin.auth.resetPasswordForEmail(email, { redirectTo });
    } catch {
      // Swallow errors — never reveal whether the email exists
    }

    // Always respond 200 (API Contract §2)
    res.status(200).json({ message: 'If an account with that email exists, a reset link has been sent.' });
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// POST /auth/update-password
//
// The mobile app receives an OTP token via the oshi://auth/reset?token= deep
// link and POSTs it here along with the new password.
//
// Uses verifyOtp to exchange the token for a session, then updates the password.
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  '/update-password',
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const parsed = ResetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      next(Errors.validation(parsed.error.flatten()));
      return;
    }

    const { token, new_password } = parsed.data;

    try {
      // Exchange the OTP token for a short-lived session
      const { data: verifyData, error: verifyError } =
        await supabaseAdmin.auth.verifyOtp({
          token_hash: token,
          type: 'recovery',
        });

      if (verifyError || !verifyData.user) {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'The password reset link is invalid or has expired. Please request a new one.',
            statusCode: 400,
          },
        });
        return;
      }

      // Update the password using the admin API
      const { error: updateError } = await supabaseAdmin.auth.admin.updateUserById(
        verifyData.user.id,
        { password: new_password },
      );

      if (updateError) {
        throw new AppError('INTERNAL_ERROR', updateError.message, 500);
      }

      res.status(200).json({ message: 'Password updated successfully. Please sign in with your new password.' });
    } catch (err) {
      next(err);
    }
  },
);

export default router;
