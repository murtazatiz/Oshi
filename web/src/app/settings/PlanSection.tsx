'use client';

import { useId } from 'react';
import { customCategoryCount } from '@/lib/categoryRules';
import { hasProFeatures } from '@/lib/libraryStore';
import { effectivePlan, freeUsage, nextMonthlyReset, PLAN_COPY, planStatusLine } from '@/lib/plan';
import type { Category, Profile } from '@/lib/types';
import styles from './settings.module.css';

/** What the upgrade line says for each plan (buying on the web arrives with #20). */
const NEXT_STEP: Record<Profile['subscription_status'], string> = {
  free: 'Pro gives you unlimited saves and Categories, Category reminders and the Morning Digest. For now, upgrade in the phone app: Settings, then Upgrade to Pro.',
  trial: 'To keep Pro after your Trial, upgrade in the phone app: Settings, then Upgrade to Pro.',
  cancelled: 'To keep Pro, subscribe again in the phone app: Settings, then Upgrade to Pro.',
  pro: 'Manage or cancel your subscription in the App Store or Google Play, wherever you bought it.',
};

/** The plan summary (#18): the phone's words, Trial days left, and Free plan usage. */
export function PlanSection({ profile, categories }: { profile: Profile; categories: Category[] }) {
  const ids = useId();
  // A cancelled Pro whose time is up reads as Free, with the Free plan's meters.
  const status = effectivePlan(profile);
  const plan = PLAN_COPY[status];
  const statusLine = planStatusLine(profile);
  const isFree = status === 'free';
  const usage = freeUsage(profile, customCategoryCount(categories));

  return (
    <section className={styles.section} aria-labelledby={`${ids}-title`}>
      <h2 id={`${ids}-title`} className={styles.sectionTitle}>
        Plan
      </h2>
      <div className={styles.planHeader}>
        <p className={styles.planName}>{plan.name}</p>
        {hasProFeatures(profile) && <span className={styles.proBadge}>Pro</span>}
      </div>
      <p className={styles.rowText}>{plan.detail}</p>
      {statusLine && <p className={styles.planStatus}>{statusLine}</p>}

      {isFree && (
        <div className={styles.meters}>
          <Meter
            label="Saves this month"
            used={usage.savesUsed}
            limit={usage.savesLimit}
            note={`Saves from the phone app and the web both count. Starts again on ${nextMonthlyReset()}.`}
          />
          <Meter
            label="Custom Categories"
            used={usage.categoriesUsed}
            limit={usage.categoriesLimit}
            note="The Categories Oshi started you with don’t count."
          />
        </div>
      )}

      <p className={styles.hint}>{NEXT_STEP[status]}</p>
    </section>
  );
}

function Meter({ label, used, limit, note }: { label: string; used: number; limit: number; note: string }) {
  const ids = useId();
  const share = Math.min(1, used / limit);
  return (
    <div className={styles.meter}>
      <div className={styles.meterLabel}>
        <span id={`${ids}-label`}>{label}</span>
        <span>
          {used} of {limit}
        </span>
      </div>
      <div
        className={styles.meterTrack}
        role="progressbar"
        aria-labelledby={`${ids}-label`}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={used}
        aria-valuetext={`${used} of ${limit}`}
        data-full={used >= limit || undefined}
      >
        <span className={styles.meterFill} style={{ width: `${share * 100}%` }} />
      </div>
      <p className={styles.caption}>{note}</p>
    </div>
  );
}
