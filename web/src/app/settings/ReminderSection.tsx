'use client';

import { useId, useState } from 'react';
import { Switch } from '@/components/Switch';
import { hasProFeatures, type SettingsOutcome, useLibraryStore } from '@/lib/libraryStore';
import {
  browserTimeZone,
  describeDays,
  formatLocalTime,
  localToUtcTimetz,
  normaliseDays,
  parseLocalTime,
  REMINDER_DAYS,
  utcTimetzToLocal,
} from '@/lib/reminderTime';
import type { Category, Profile, ReminderDay } from '@/lib/types';
import { GetTheAppCard } from './GetTheAppCard';
import styles from './settings.module.css';

interface ReminderSectionProps {
  profile: Profile;
  categories: Category[];
  isOnline: boolean;
}

type Status = { kind: 'idle' } | { kind: 'busy' } | { kind: 'saved' } | { kind: 'error'; message: string };

/** A Category's own reminder, in local "HH:MM", or null for none. */
function savedCategoryTime(category: Category): string | null {
  return category.reminder_override_time ? utcTimetzToLocal(category.reminder_override_time) : null;
}

/**
 * The daily reminder (time and days), the Morning Digest and per-Category
 * reminder times (#18), stored in UTC from this browser's local time exactly
 * as the phone does. Pro-only controls show locked on the Free plan.
 *
 * Only changed values are held here (drafts); everything else shows the
 * saved value, so a change made on the phone appears as long as it isn't
 * being edited. One Save button sends them all.
 */
export function ReminderSection({ profile, categories, isOnline }: ReminderSectionProps) {
  const ids = useId();
  const saveReminders = useLibraryStore((s) => s.saveReminders);
  const setCategoryReminder = useLibraryStore((s) => s.setCategoryReminder);
  const isPro = hasProFeatures(profile);

  const savedTime = utcTimetzToLocal(profile.reminder_time);
  const savedDays = normaliseDays(profile.reminder_days ?? []);
  // On the Free plan it reads off, as on the phone, even if it was left on from a Trial.
  const savedDigest = isPro && profile.morning_digest;

  const [draftTime, setDraftTime] = useState<string | null>(null);
  const [draftDays, setDraftDays] = useState<ReminderDay[] | null>(null);
  const [draftDigest, setDraftDigest] = useState<boolean | null>(null);
  const [categoryDrafts, setCategoryDrafts] = useState<Record<string, string | null>>({});
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  const time = draftTime ?? savedTime;
  const days = draftDays ?? savedDays;
  const digest = draftDigest ?? savedDigest;
  const categoryTime = (category: Category): string | null =>
    category.id in categoryDrafts ? (categoryDrafts[category.id] ?? null) : savedCategoryTime(category);

  const isTimeChanged = time !== savedTime;
  const isDaysChanged = days.join() !== savedDays.join();
  const isDigestChanged = isPro && digest !== savedDigest;
  const changedCategories = isPro
    ? categories.filter((c) => c.id in categoryDrafts && categoryTime(c) !== savedCategoryTime(c))
    : [];
  const isDirty = isTimeChanged || isDaysChanged || isDigestChanged || changedCategories.length > 0;

  const timeProblem = parseLocalTime(time) ? null : 'Choose a time.';
  const daysProblem = days.length === 0 ? 'Choose at least one day.' : null;
  const categoryProblem = changedCategories.some((c) => {
    const t = categoryTime(c);
    return t !== null && !parseLocalTime(t);
  })
    ? 'Choose a time for each Category that has its own reminder.'
    : null;
  const isBusy = status.kind === 'busy';
  const canSave = isDirty && !timeProblem && !daysProblem && !categoryProblem && isOnline && !isBusy;
  const ownTimeCount = categories.filter((c) => categoryTime(c) !== null).length;
  const zone = browserTimeZone();

  function edited(): void {
    if (status.kind !== 'busy') setStatus({ kind: 'idle' });
  }

  function toggleDay(day: ReminderDay): void {
    const next = days.includes(day) ? days.filter((d) => d !== day) : normaliseDays([...days, day]);
    setDraftDays(next);
    edited();
  }

  function discard(): void {
    setDraftTime(null);
    setDraftDays(null);
    setDraftDigest(null);
    setCategoryDrafts({});
    setStatus({ kind: 'idle' });
  }

  async function handleSave(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSave) return;
    setStatus({ kind: 'busy' });

    const daily: Parameters<typeof saveReminders>[0] = {};
    if (isTimeChanged) {
      const utc = localToUtcTimetz(time);
      if (utc) daily.reminder_time = utc;
    }
    if (isDaysChanged) daily.reminder_days = days;
    if (isDigestChanged) daily.morning_digest = digest;

    const jobs: Promise<{ key: string; outcome: SettingsOutcome }>[] = [];
    if (Object.keys(daily).length > 0) {
      jobs.push(saveReminders(daily).then((outcome) => ({ key: 'daily', outcome })));
    }
    for (const category of changedCategories) {
      const local = categoryTime(category);
      const utc = local === null ? null : localToUtcTimetz(local);
      jobs.push(setCategoryReminder(category.id, utc).then((outcome) => ({ key: category.id, outcome })));
    }
    const results = await Promise.all(jobs);

    // What went through is saved; what didn't stays as typed, to try again.
    const saved = new Set(results.filter((r) => r.outcome.kind === 'done').map((r) => r.key));
    if (saved.has('daily')) {
      setDraftTime(null);
      setDraftDays(null);
      setDraftDigest(null);
    }
    setCategoryDrafts((drafts) => Object.fromEntries(Object.entries(drafts).filter(([id]) => !saved.has(id))));
    const messages = results.flatMap((r) => (r.outcome.kind === 'failed' ? [r.outcome.message] : []));
    setStatus(messages.length > 0 ? { kind: 'error', message: [...new Set(messages)].join(' ') } : { kind: 'saved' });
  }

  return (
    <section className={styles.section} aria-labelledby={`${ids}-title`}>
      <h2 id={`${ids}-title`} className={styles.sectionTitle}>
        Reminders
      </h2>

      <GetTheAppCard profile={profile} />

      <form onSubmit={(e) => void handleSave(e)} noValidate className={styles.reminderForm}>
        <div className={styles.fieldGroup}>
          <label className={styles.fieldLabel} htmlFor={`${ids}-time`}>
            Daily reminder
          </label>
          <input
            id={`${ids}-time`}
            type="time"
            step={60}
            required
            className={`${styles.input} ${styles.timeInput}`}
            value={time}
            onChange={(e) => {
              setDraftTime(e.target.value);
              edited();
            }}
            aria-invalid={timeProblem ? true : undefined}
            aria-describedby={`${ids}-time-note`}
          />
          <p id={`${ids}-time-note`} className={timeProblem ? styles.problem : styles.hint}>
            {timeProblem ??
              `Your time${zone ? ` (${zone.replace(/_/g, ' ')})` : ''}. Oshi skips it when nothing is unread, or when you've opened Oshi on your phone or here in the 2 hours before.`}
          </p>
        </div>

        <fieldset className={styles.fieldGroup} aria-describedby={daysProblem ? `${ids}-days-note` : undefined}>
          <legend className={styles.fieldLabel}>On these days</legend>
          <div className={styles.days}>
            {REMINDER_DAYS.map((day) => (
              <button
                key={day.value}
                type="button"
                className={styles.dayChip}
                aria-pressed={days.includes(day.value)}
                aria-label={day.long}
                onClick={() => toggleDay(day.value)}
              >
                {day.short}
              </button>
            ))}
          </div>
          <p id={`${ids}-days-note`} className={daysProblem ? styles.problem : styles.hint}>
            {daysProblem ?? describeDays(days)}
          </p>
        </fieldset>

        <div className={styles.row} data-locked={!isPro || undefined}>
          <div className={styles.rowBody}>
            <p id={`${ids}-digest`} className={styles.rowTitle}>
              Morning Digest {!isPro && <span className={styles.proBadge}>Pro</span>}
            </p>
            <p id={`${ids}-digest-text`} className={styles.rowText}>
              A summary of yesterday&apos;s saves at 8 AM your time.
              {!isPro && ' Comes with Pro: upgrade in the phone app.'}
            </p>
          </div>
          <Switch
            isOn={digest}
            onChange={(isOn) => {
              setDraftDigest(isOn);
              edited();
            }}
            labelledBy={`${ids}-digest`}
            describedBy={`${ids}-digest-text`}
            isDisabled={!isPro || !isOnline}
          />
        </div>

        {isPro ? (
          <details className={styles.details}>
            <summary className={styles.summary}>
              <span className={styles.rowBody}>
                <span className={styles.rowTitle}>Category reminders</span>
                <span className={styles.rowText}>
                  {ownTimeCount === 0
                    ? 'Give a Category its own reminder time.'
                    : ownTimeCount === 1
                      ? '1 Category has its own time.'
                      : `${ownTimeCount} Categories have their own time.`}
                </span>
              </span>
            </summary>
            <p className={styles.hint}>
              A Category with its own time gets its own reminder, and is left out of the daily one.
            </p>
            <ul className={styles.categoryList}>
              {categories.map((category) => {
                const own = categoryTime(category);
                return (
                  <li key={category.id} className={styles.categoryRow}>
                    <span className={styles.categoryName}>
                      <span aria-hidden="true">{category.emoji || '📁'}</span> {category.name}
                    </span>
                    {own !== null ? (
                      <input
                        type="time"
                        step={60}
                        className={`${styles.input} ${styles.timeInput} ${styles.smallTime}`}
                        value={own}
                        aria-label={`Reminder time for ${category.name}`}
                        onChange={(e) => {
                          setCategoryDrafts((d) => ({ ...d, [category.id]: e.target.value }));
                          edited();
                        }}
                      />
                    ) : (
                      <span className={styles.rowText}>Daily reminder</span>
                    )}
                    <Switch
                      isOn={own !== null}
                      label={`Own reminder time for ${category.name}`}
                      isDisabled={!isOnline}
                      onChange={(isOn) => {
                        setCategoryDrafts((d) => ({ ...d, [category.id]: isOn ? (savedCategoryTime(category) ?? time) : null }));
                        edited();
                      }}
                    />
                  </li>
                );
              })}
            </ul>
            {categoryProblem && <p className={styles.problem}>{categoryProblem}</p>}
          </details>
        ) : (
          <div className={styles.row} data-locked="">
            <div className={styles.rowBody}>
              <p className={styles.rowTitle}>
                Category reminders <span className={styles.proBadge}>Pro</span>
              </p>
              <p className={styles.rowText}>
                Give a Category its own reminder time. Comes with Pro: upgrade in the phone app.
              </p>
            </div>
          </div>
        )}

        <div className={styles.formFooter}>
          <p
            className={status.kind === 'error' ? styles.problem : styles.hint}
            role={status.kind === 'error' ? 'alert' : 'status'}
          >
            {status.kind === 'error'
              ? status.message
              : status.kind === 'saved'
                ? `Saved. Daily reminder: ${formatLocalTime(savedTime)}, ${describeDays(savedDays)}.`
                : isDirty
                  ? 'You have unsaved changes.'
                  : ''}
          </p>
          {isDirty && (
            <button type="button" className={styles.secondaryButton} onClick={discard} disabled={isBusy}>
              Discard
            </button>
          )}
          <button type="submit" className={styles.primaryButton} disabled={!canSave}>
            {isBusy ? 'Saving…' : 'Save reminders'}
          </button>
        </div>
      </form>
    </section>
  );
}
