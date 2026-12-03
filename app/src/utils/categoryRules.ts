/**
 * The rules for naming Categories on the phone: the same as the web app's
 * (web/src/lib/categoryRules.ts), and enforced by the server too
 * (backend/src/routes/categories.ts, API contract §4).
 *
 * - "Other" keeps its name: the server finds it by name, to take a deleted
 *   Category's Saves and as the AI's fallback.
 * - Two Categories can't share a name, ignoring case and spaces, because the
 *   AI matches names ignoring case.
 *
 * Both apply only when a name changes, as on the server, so an old duplicate
 * never blocks an emoji change.
 */

/** The name box allows 40 characters (the server allows 50). */
export const CATEGORY_NAME_MAX = 40;
export const OTHER_CATEGORY_NAME = 'Other';

/** Whether this is the fallback Category, which can't be deleted or renamed. */
export function isOtherCategory(category: { name: string }): boolean {
  return category.name === OTHER_CATEGORY_NAME;
}

/**
 * What's wrong with this name, or null when it's fine. `editingId` is the
 * Category being renamed, which may keep its own name in another case.
 * Wording matches the web app's.
 */
export function nameProblem(
  name: string,
  categories: { id: string; name: string }[],
  editingId: string | null,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Give it a name.';
  if (trimmed.length > CATEGORY_NAME_MAX) return `Keep it to ${CATEGORY_NAME_MAX} characters.`;
  const wanted = trimmed.toLowerCase();
  const clash = categories.find((c) => c.id !== editingId && c.name.trim().toLowerCase() === wanted);
  if (clash) return `You already have a Category called “${clash.name}”.`;
  return null;
}
