'use client';

import styles from './Switch.module.css';

interface SwitchProps {
  isOn: boolean;
  onChange: (isOn: boolean) => void;
  /** Names the switch: the id of its visible label, or `label` when there's none */
  labelledBy?: string;
  label?: string;
  describedBy?: string;
  isDisabled?: boolean;
}

/** An on/off switch (WAI-ARIA "switch"): Space or Enter flips it. */
export function Switch({ isOn, onChange, labelledBy, label, describedBy, isDisabled = false }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isOn}
      aria-labelledby={labelledBy}
      aria-label={label}
      aria-describedby={describedBy}
      className={styles.switch}
      disabled={isDisabled}
      onClick={() => onChange(!isOn)}
    >
      <span className={styles.thumb} aria-hidden="true" />
    </button>
  );
}
