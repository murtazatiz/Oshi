/**
 * The Streak's milestones and their words (PRD §3.4.4), the same as the
 * phone's (app/src/store/subscriptionStore.ts STREAK_MILESTONES and
 * app/src/components/MilestoneCelebration.tsx). The server counts the Streak
 * (ADR-0029); the apps only show it.
 */
export const STREAK_MILESTONES = [3, 7, 14, 30, 60, 100] as const;

export function isStreakMilestone(count: number): boolean {
  return (STREAK_MILESTONES as readonly number[]).includes(count);
}

export interface MilestoneCopy {
  badge: string;
  title: string;
  subtitle: string;
}

const MILESTONE_COPY: Record<number, MilestoneCopy> = {
  3: { badge: '🥉', title: '3-Day Streak!', subtitle: "You're building a habit — keep going!" },
  7: { badge: '🥈', title: '7-Day Streak!', subtitle: 'A full week of intentional content!' },
  14: { badge: '🥇', title: '14-Day Streak!', subtitle: 'Two weeks strong — impressive!' },
  30: { badge: '🏆', title: '30-Day Streak!', subtitle: "One month of consistency — you're unstoppable!" },
  60: { badge: '💎', title: '60-Day Streak!', subtitle: 'Two months — content mastery unlocked!' },
  100: { badge: '👑', title: '100-Day Streak!', subtitle: 'Legendary! You are a true Oshi.' },
};

export function milestoneCopy(days: number): MilestoneCopy {
  return MILESTONE_COPY[days] ?? { badge: '⭐', title: `${days}-Day Streak!`, subtitle: 'Amazing progress!' };
}

/** "1 day" / "5 days" */
export function daysLabel(count: number): string {
  return count === 1 ? '1 day' : `${count} days`;
}
