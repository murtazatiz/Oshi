/**
 * The server's password rules (backend/src/routes/auth.ts: SignupSchema and
 * ResetPasswordSchema), checked before sending so the person sees why at once.
 */
export const PASSWORD_MIN_LENGTH = 8;

/** Why this password won't do, or null when it's fine. */
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (!/\d/.test(password)) return 'Include at least one number.';
  return null;
}
