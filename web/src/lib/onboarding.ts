/**
 * Web onboarding (#24, PRD #8 "Onboarding"): shown only to an account created
 * in this sign-in. Sign-up marks the new account in this tab's sessionStorage,
 * and /welcome shows its steps only while the mark matches the signed-in
 * account, so a returning account, or one set up on the phone, goes straight
 * to the Library. The mark also keeps the step, so a reload carries on where
 * it was. (A first Google or Apple sign-in will set the same mark, #25.)
 *
 * sessionStorage can be unavailable (blocked site data): then nothing is
 * remembered, and /welcome still shows the steps to whoever sign-up sent there.
 */

/** The steps, by the names analytics records (the phone's names where it has the same step). */
export const ONBOARDING_STEPS = ['reminder_setup', 'first_save_prompt', 'get_the_app'] as const;

const KEY = 'oshi.onboarding';

interface Mark {
  userId: string;
  step: number;
}

function isMark(value: unknown): value is Mark {
  if (typeof value !== 'object' || value === null) return false;
  const mark = value as Record<string, unknown>;
  return typeof mark['userId'] === 'string' && typeof mark['step'] === 'number';
}

function write(mark: Mark): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(mark));
  } catch {
    // Storage blocked: the steps still show this time, they just aren't remembered.
  }
}

/** The account was just created here: show it the steps. */
export function markNewAccount(userId: string): void {
  write({ userId, step: 0 });
}

/**
 * Where this account is in onboarding: the step to show, or null when it
 * isn't new here (send it to the Library).
 */
export function onboardingStep(userId: string): number | null {
  let raw: string | null;
  try {
    raw = window.sessionStorage.getItem(KEY);
  } catch {
    return 0;
  }
  if (raw === null) return null;
  try {
    const mark: unknown = JSON.parse(raw);
    if (!isMark(mark) || mark.userId !== userId) return null;
    return Math.min(Math.max(0, Math.floor(mark.step)), ONBOARDING_STEPS.length - 1);
  } catch {
    return null;
  }
}

export function saveOnboardingStep(userId: string, step: number): void {
  write({ userId, step });
}

/** Done or skipped: from now on this account goes straight to the Library. */
export function finishOnboarding(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was stored.
  }
}
