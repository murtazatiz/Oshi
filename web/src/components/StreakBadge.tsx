import { daysLabel } from '@/lib/streak';
import styles from './StreakBadge.module.css';

/**
 * The Streak's flame and count (#23), as in the phone's Library header.
 * Nothing at 0, like the phone: no flame when it's cold.
 */
export function StreakBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  const label = `${daysLabel(count)} in a row with a Save opened`;
  return (
    <span
      className={styles.badge}
      role="img"
      aria-label={`Streak: ${label}`}
      title={`Your Streak: ${label}. Open one every day to keep it going.`}
    >
      <span aria-hidden="true">🔥</span>
      <span className={styles.count} aria-hidden="true">
        {count}
      </span>
    </span>
  );
}
