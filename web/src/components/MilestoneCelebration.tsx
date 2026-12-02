'use client';

import { useEffect, useId, useRef } from 'react';
import { milestoneCopy } from '@/lib/streak';
import styles from './MilestoneCelebration.module.css';

/** As on the phone: it closes itself after 5 seconds. */
const AUTO_CLOSE_MS = 5_000;
const CONFETTI_COLOURS = ['#e94560', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', '#fde68a'];
const CONFETTI_PIECES = 48;

/** The same scatter every time (no randomness during render). */
const confetti = Array.from({ length: CONFETTI_PIECES }, (_, i) => ({
  left: (i * 37) % 100,
  delay: ((i * 53) % 900) / 1000,
  duration: 2.2 + ((i * 29) % 14) / 10,
  drift: ((i * 71) % 120) - 60,
  spin: 360 + ((i * 97) % 540),
  colour: CONFETTI_COLOURS[i % CONFETTI_COLOURS.length],
  isRound: i % 3 === 0,
}));

/**
 * The Streak milestone celebration (#23, PRD §3.4.4): shown when opening a Save
 * on the web reached 3, 7, 14, 30, 60 or 100 days. The same words as the
 * phone, with confetti (still for people who prefer reduced motion).
 */
export function MilestoneCelebration({ days, onClose }: { days: number; onClose: () => void }) {
  const ids = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const copy = milestoneCopy(days);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    const timer = setTimeout(onClose, AUTO_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      className={styles.overlay}
      aria-labelledby={`${ids}-title`}
      aria-describedby={`${ids}-text`}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={styles.confetti} aria-hidden="true">
        {confetti.map((piece, i) => (
          <span
            key={i}
            className={styles.piece}
            data-round={piece.isRound || undefined}
            style={
              {
                left: `${piece.left}%`,
                background: piece.colour,
                animationDelay: `${piece.delay}s`,
                animationDuration: `${piece.duration}s`,
                '--drift': `${piece.drift}px`,
                '--spin': `${piece.spin}deg`,
              } as React.CSSProperties
            }
          />
        ))}
      </div>

      <div className={styles.card}>
        <p className={styles.badge} aria-hidden="true">
          {copy.badge}
        </p>
        <h2 id={`${ids}-title`} className={styles.title}>
          {copy.title}
        </h2>
        <p id={`${ids}-text`} className={styles.subtitle}>
          {copy.subtitle}
        </p>
        <p className={styles.streak}>
          <span aria-hidden="true">🔥</span>
          <span className={styles.number}>{days}</span>
          <span className={styles.label}>day Streak</span>
        </p>
        <button type="button" className={styles.continue} onClick={onClose} autoFocus>
          Continue
        </button>
      </div>
    </dialog>
  );
}
