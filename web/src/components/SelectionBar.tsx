'use client';

import { useId } from 'react';
import type { Category } from '@/lib/types';
import styles from './SelectionBar.module.css';

interface SelectionBarProps {
  /** Ticked Saves on screen */
  count: number;
  /** Saves on screen: what "Select all" ticks */
  visibleCount: number;
  categories: Category[];
  /** Offline: nothing can be sent, so the actions are off */
  isOnline: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  onDone: () => void;
  onSkip: () => void;
  onMove: (categoryId: string) => void;
  onDelete: () => void;
}

/**
 * The bar at the bottom of the Library while Saves are ticked (#22): how many,
 * "Select all" for the open Category or filter, and the bulk actions. Every
 * action can be undone from the toast that follows.
 */
export function SelectionBar(props: SelectionBarProps) {
  const ids = useId();
  const isDisabled = !props.isOnline;

  return (
    <div className={styles.bar} role="region" aria-label="Selected Saves">
      <button
        type="button"
        className={styles.clear}
        onClick={props.onClear}
        aria-label="Clear selection"
        title="Clear selection (Esc)"
      >
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </button>

      <p className={styles.count} role="status">
        {props.count} selected
      </p>
      {props.count < props.visibleCount && (
        <button type="button" className={styles.selectAll} onClick={props.onSelectAll}>
          Select all {props.visibleCount}
        </button>
      )}

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.action}
          onClick={props.onDone}
          disabled={isDisabled}
          title="Mark done (d)"
        >
          <span aria-hidden="true">✓</span> Done
        </button>
        <button type="button" className={styles.action} onClick={props.onSkip} disabled={isDisabled} title="Skip (s)">
          Skip
        </button>
        <label className={styles.moveLabel} htmlFor={`${ids}-move`}>
          <span className={styles.visuallyHidden}>Move the selected Saves to a Category</span>
          <select
            id={`${ids}-move`}
            className={`${styles.action} ${styles.move}`}
            value=""
            disabled={isDisabled}
            onChange={(e) => {
              if (e.target.value) props.onMove(e.target.value);
            }}
          >
            <option value="" disabled>
              Move to…
            </option>
            {props.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.emoji ? `${c.emoji} ` : ''}
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className={`${styles.action} ${styles.delete}`}
          onClick={props.onDelete}
          disabled={isDisabled}
        >
          Delete
        </button>
      </div>
    </div>
  );
}
