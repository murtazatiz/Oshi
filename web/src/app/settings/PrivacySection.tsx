'use client';

import { useId, useState } from 'react';
import { Switch } from '@/components/Switch';
import { useLibraryStore } from '@/lib/libraryStore';
import type { Profile } from '@/lib/types';
import styles from './settings.module.css';

/**
 * The analytics opt-out (#18, ADR-0024), stored on the account so Oshi's
 * server respects it too. It saves the moment it's switched, and switches
 * back with a message if that fails.
 */
export function PrivacySection({ profile, isOnline }: { profile: Profile; isOnline: boolean }) {
  const ids = useId();
  const setAnalyticsOptOut = useLibraryStore((s) => s.setAnalyticsOptOut);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const isSharing = !(profile.analytics_opt_out ?? false);

  async function handleChange(share: boolean): Promise<void> {
    setIsBusy(true);
    setError(null);
    const outcome = await setAnalyticsOptOut(!share);
    setIsBusy(false);
    if (outcome.kind === 'failed') setError(outcome.message);
  }

  return (
    <section className={styles.section} aria-labelledby={`${ids}-title`}>
      <h2 id={`${ids}-title`} className={styles.sectionTitle}>
        Privacy
      </h2>
      <div className={styles.row}>
        <div className={styles.rowBody}>
          <p id={`${ids}-label`} className={styles.rowTitle}>
            Share anonymous usage data
          </p>
          <p id={`${ids}-text`} className={styles.rowText}>
            Helps improve Oshi. When it&apos;s off, Oshi stops recording how you use your account, here and on its
            server. The phone app has its own switch for that phone.
          </p>
        </div>
        <Switch
          isOn={isSharing}
          onChange={(share) => void handleChange(share)}
          labelledBy={`${ids}-label`}
          describedBy={`${ids}-text`}
          isDisabled={!isOnline || isBusy}
        />
      </div>
      {error && (
        <p className={styles.problem} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
