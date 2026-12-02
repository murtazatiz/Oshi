/**
 * Free-plan limits (PRD §8.1), copied from backend/src/constants/limits.ts so
 * the web can say how many saves are left before the server says no. The
 * server is the one that enforces them; keep the numbers in step.
 */

/** Saves per calendar month, counted across the phone and the web together. */
export const FREE_MONTHLY_SAVE_LIMIT = 20;

/** Custom Categories (the 11 seeded defaults never count, ADR-0019). */
export const FREE_CUSTOM_CATEGORY_LIMIT = 3;
