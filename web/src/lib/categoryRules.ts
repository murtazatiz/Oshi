/**
 * The rules for making and changing Categories on the web (#17), kept apart
 * from the screens so they can be checked on their own.
 *
 * The phone's rules (PRD §3.7.3), plus two guards the server's own lookups
 * need: "Other" keeps its name (the server finds it by name, both to take a
 * deleted Category's Saves and as the AI's fallback), and two Categories
 * can't share a name (the AI matches names ignoring case). The phone
 * (app/src/utils/categoryRules.ts) and the server (routes/categories.ts,
 * 409 CATEGORY_NAME_TAKEN) apply the same two rules.
 */
import { FREE_CUSTOM_CATEGORY_LIMIT } from './limits';
import { hasProAccess } from './plan';
import type { Category, Profile } from './types';

/** The phone's name box allows 40 characters (the server allows 50). */
export const CATEGORY_NAME_MAX = 40;
export const DEFAULT_CATEGORY_EMOJI = '📌';
export const OTHER_CATEGORY_NAME = 'Other';

/** Ready-made choices; any single emoji can be typed instead. The defaults' own come first. */
export const EMOJI_CHOICES = [
  '🎓', '💼', '✈️', '🍔', '💪', '🎬', '🛍️', '✨', '💻', '👥', '📌',
  '📚', '🍳', '🌱', '🏠', '💰', '🎨', '🎵', '🎮', '⚽', '🧘', '🧠',
  '💡', '🛠️', '🚗', '🌍', '📷', '🐶', '👶', '❤️', '🔬', '📈',
];

/** Whether this is the fallback Category, which can't be deleted or renamed. */
export function isOtherCategory(category: Pick<Category, 'name'>): boolean {
  return category.name === OTHER_CATEGORY_NAME;
}

/** Categories the person made; the 11 they started with never count (ADR-0019). */
export function customCategoryCount(categories: Pick<Category, 'is_system_default'>[]): number {
  return categories.filter((c) => !c.is_system_default).length;
}

/**
 * How many more Categories the person can make, or null when there's no
 * limit (Pro, Trial, cancelled Pro until it ends) or the plan isn't known yet
 * (the server still checks).
 */
export function categoriesLeft(categories: Pick<Category, 'is_system_default'>[], profile: Profile | null): number | null {
  if (!profile) return null;
  if (hasProAccess(profile)) return null;
  return Math.max(0, FREE_CUSTOM_CATEGORY_LIMIT - customCategoryCount(categories));
}

/**
 * What's wrong with this name, or null when it's fine. `editingId` is the
 * Category being renamed, which may keep its own name.
 */
export function nameProblem(
  name: string,
  categories: Pick<Category, 'id' | 'name'>[],
  editingId: string | null,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Give it a name.';
  if (trimmed.length > CATEGORY_NAME_MAX) return `Keep it to ${CATEGORY_NAME_MAX} characters.`;
  const clash = categories.find((c) => c.id !== editingId && c.name.trim().toLowerCase() === trimmed.toLowerCase());
  if (clash) return `You already have a Category called “${clash.name}”.`;
  return null;
}

function graphemes(text: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

/**
 * The emoji to keep from what was typed: the last whole character, so typing
 * a new one replaces the old. Null when there's nothing usable.
 */
export function pickEmoji(typed: string): string | null {
  const last = graphemes(typed.trim()).at(-1);
  // The server allows up to 10 characters; a flag or family emoji fits.
  if (!last || last.trim() === '' || last.length > 10) return null;
  return last;
}
