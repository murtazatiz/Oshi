'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import { AppQrCode, StoreLinks } from '@/components/GetTheApp';
import { normaliseLink } from '@/lib/addLinks';
import analytics from '@/lib/analytics';
import { hostnameOf } from '@/lib/format';
import { useLibraryStore } from '@/lib/libraryStore';
import { finishOnboarding, ONBOARDING_STEPS, onboardingStep, saveOnboardingStep } from '@/lib/onboarding';
import { getPlatformMeta } from '@/lib/platforms';
import { startPresence } from '@/lib/presence';
import { startLiveUpdates } from '@/lib/realtime';
import {
  browserTimeZone,
  DEFAULT_LOCAL_TIME,
  describeDays,
  localToUtcTimetz,
  normaliseDays,
  parseLocalTime,
  REMINDER_DAYS,
} from '@/lib/reminderTime';
import { getSupabase } from '@/lib/supabase/client';
import type { ReminderDay, Save } from '@/lib/types';
import styles from './welcome.module.css';

const STEP_COUNT = ONBOARDING_STEPS.length;

/**
 * Onboarding after a web sign-up (#24, PRD #8 stories 14–17): a reminder
 * time, the first link, then the phone app. Only for an account created in
 * this sign-in (lib/onboarding.ts); anyone else is sent to the Library.
 * Every step can be skipped, and "Skip to my Library" leaves at any point.
 */
export function WelcomeView() {
  const router = useRouter();
  const load = useLibraryStore((s) => s.load);
  const loadProfile = useLibraryStore((s) => s.loadProfile);
  const [userId, setUserId] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [step, setStep] = useState<number | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const hasMoved = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    let stopLiveUpdates: (() => void) | null = null;
    // "Opened Oshi" and this browser's time zone, as on every signed-in page (#18).
    const stopPresence = startPresence();
    // The Categories, so the first Save can show where the AI put it; live
    // updates bring the AI's answer (Realtime, never polling).
    void load({ signal: controller.signal });
    void loadProfile();
    void getSupabase()
      .auth.getUser()
      .then(({ data }) => {
        if (controller.signal.aborted || !data.user) return;
        const at = onboardingStep(data.user.id);
        if (at === null) {
          // Not created in this sign-in: straight to the Library.
          router.replace('/');
          return;
        }
        setUserId(data.user.id);
        setEmail(data.user.email ?? null);
        setStep(at);
        stopLiveUpdates = startLiveUpdates(data.user.id);
      });
    return () => {
      controller.abort();
      stopPresence();
      stopLiveUpdates?.();
    };
  }, [load, loadProfile, router]);

  // A new step: put the reader at its heading (not on the first one, which autofocuses its field).
  useEffect(() => {
    if (step !== null && hasMoved.current) headingRef.current?.focus();
  }, [step]);

  function leave(): void {
    finishOnboarding();
    router.replace('/');
  }

  /** On to the next step; `isCompleted` is false when the step was skipped. */
  function advance(isCompleted: boolean): void {
    if (step === null || userId === null) return;
    if (isCompleted) analytics.onboardingStepCompleted(step, ONBOARDING_STEPS[step] ?? 'unknown');
    if (step >= STEP_COUNT - 1) {
      analytics.onboardingCompleted();
      leave();
      return;
    }
    hasMoved.current = true;
    saveOnboardingStep(userId, step + 1);
    setStep(step + 1);
  }

  function skipAll(): void {
    if (step !== null) analytics.onboardingSkipped(step);
    leave();
  }

  return (
    <main className={styles.page}>
      <header className={styles.top}>
        <p className={styles.wordmark}>Oshi</p>
        {step !== null && (
          <button type="button" className={styles.skipAll} onClick={skipAll}>
            Skip to my Library
          </button>
        )}
      </header>

      <div className={styles.card}>
        {step === null ? (
          <p className={styles.loading} role="status">
            Getting your Library ready…
          </p>
        ) : (
          <>
            <div className={styles.progress}>
              <p className={styles.stepCount}>
                Step {step + 1} of {STEP_COUNT}
              </p>
              <div className={styles.bar} aria-hidden="true">
                {ONBOARDING_STEPS.map((name, i) => (
                  <span key={name} className={styles.segment} data-done={i <= step || undefined} />
                ))}
              </div>
            </div>
            {step === 0 && <ReminderStep headingRef={headingRef} onNext={advance} />}
            {step === 1 && <FirstSaveStep headingRef={headingRef} onNext={advance} />}
            {step === 2 && <PhoneAppStep headingRef={headingRef} email={email} onNext={advance} />}
          </>
        )}
      </div>
    </main>
  );
}

interface StepProps {
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** true: done; false: skipped */
  onNext: (isCompleted: boolean) => void;
}

function StepHeading({ headingRef, icon, title, children }: {
  headingRef: StepProps['headingRef'];
  icon: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className={styles.stepHead}>
      <p className={styles.icon} aria-hidden="true">
        {icon}
      </p>
      <h1 ref={headingRef} tabIndex={-1} className={styles.title}>
        {title}
      </h1>
      <p className={styles.intro}>{children}</p>
    </div>
  );
}

// ── 1. The daily reminder ────────────────────────────────────────────────────

const EVERY_DAY: ReminderDay[] = REMINDER_DAYS.map((d) => d.value);

function ReminderStep({ headingRef, onNext }: StepProps) {
  const ids = useId();
  const saveReminders = useLibraryStore((s) => s.saveReminders);
  const isOnline = useLibraryStore((s) => s.isOnline);
  const [time, setTime] = useState(DEFAULT_LOCAL_TIME);
  const [days, setDays] = useState<ReminderDay[]>(EVERY_DAY);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const zone = browserTimeZone();

  const timeProblem = parseLocalTime(time) ? null : 'Choose a time.';
  const daysProblem = days.length === 0 ? 'Choose at least one day.' : null;

  function toggleDay(day: ReminderDay): void {
    setDays((current) => (current.includes(day) ? current.filter((d) => d !== day) : normaliseDays([...current, day])));
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const utc = localToUtcTimetz(time);
    if (isSaving || !utc || daysProblem || !isOnline) return;
    setIsSaving(true);
    setError(null);
    // Stored in UTC from this browser's time, exactly as the phone does (lib/reminderTime.ts).
    const outcome = await saveReminders({ reminder_time: utc, reminder_days: days }, { via: 'onboarding' });
    setIsSaving(false);
    if (outcome.kind === 'done') onNext(true);
    else setError(`${outcome.message} Try again, or skip: you can set it later in Settings.`);
  }

  return (
    <>
      <StepHeading headingRef={headingRef} icon="🔔" title="Set your daily reminder">
        Oshi nudges you once a day to come back to what you saved. Reminders arrive in the Oshi phone app,
        which you can get in a moment.
      </StepHeading>

      <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${ids}-time`}>
            Remind me at
          </label>
          <input
            id={`${ids}-time`}
            type="time"
            step={60}
            required
            className={styles.timeInput}
            value={time}
            onChange={(e) => {
              setTime(e.target.value);
              setError(null);
            }}
            aria-invalid={timeProblem ? true : undefined}
            aria-describedby={`${ids}-time-note`}
            autoFocus
          />
          <p id={`${ids}-time-note`} className={timeProblem ? styles.problem : styles.hint}>
            {timeProblem ?? `Your time${zone ? ` (${zone.replace(/_/g, ' ')})` : ''}.`}
          </p>
        </div>

        <fieldset className={styles.field}>
          <legend className={styles.label}>On these days</legend>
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
          <p className={daysProblem ? styles.problem : styles.hint}>{daysProblem ?? describeDays(days)}</p>
        </fieldset>

        {!isOnline && <p className={styles.hint}>You&apos;re offline. Connect to save your reminder.</p>}

        <div className={styles.actions}>
          <button
            type="submit"
            className={styles.primary}
            disabled={isSaving || Boolean(timeProblem || daysProblem) || !isOnline}
          >
            {isSaving ? 'Saving…' : 'Continue'}
          </button>
          <button type="button" className={styles.secondary} onClick={() => onNext(false)}>
            Skip for now
          </button>
        </div>
      </form>
    </>
  );
}

// ── 2. The first link ────────────────────────────────────────────────────────

function FirstSaveStep({ headingRef, onNext }: StepProps) {
  const ids = useId();
  const addSave = useLibraryStore((s) => s.addSave);
  const isOnline = useLibraryStore((s) => s.isOnline);
  const categories = useLibraryStore((s) => s.categories);
  const [text, setText] = useState('');
  const [savedId, setSavedId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = useLibraryStore((s) => (savedId ? (s.allSaves.find((x) => x.id === savedId) ?? null) : null));
  const emoji = save?.category ? (categories.find((c) => c.id === save.category?.id)?.emoji ?? null) : null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (isSaving || !isOnline) return;
    const url = normaliseLink(text);
    if (!url) {
      setProblem('That doesn’t look like a link. Paste the whole address, like https://youtu.be/…');
      return;
    }
    setIsSaving(true);
    setProblem(null);
    const outcome = await addSave(url);
    setIsSaving(false);
    switch (outcome.kind) {
      case 'added':
      case 'duplicate':
        setSavedId(outcome.saveId);
        return;
      case 'limit':
      case 'failed':
        setProblem(outcome.message);
        return;
      case 'rate-limited':
        setProblem('Too many links at once. Wait a moment and try again.');
    }
  }

  return (
    <>
      <StepHeading headingRef={headingRef} icon="✨" title="Save your first link">
        Paste a link to a video, post or article you want to come back to. Oshi&apos;s AI sorts it into a
        Category and sums it up for you.
      </StepHeading>

      {save ? (
        <div className={styles.form}>
          <FirstSavePreview save={save} emoji={emoji} />
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={() => onNext(true)}>
              Continue
            </button>
          </div>
        </div>
      ) : (
        <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
          <div className={styles.field}>
            <label className={styles.label} htmlFor={`${ids}-link`}>
              Link
            </label>
            <input
              id={`${ids}-link`}
              type="url"
              inputMode="url"
              autoComplete="off"
              className={styles.input}
              placeholder="https://"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setProblem(null);
              }}
              aria-invalid={problem ? true : undefined}
              aria-describedby={`${ids}-link-note`}
              autoFocus
            />
            <p id={`${ids}-link-note`} className={problem ? styles.problem : styles.hint} role={problem ? 'alert' : undefined}>
              {problem ?? 'YouTube, Instagram, TikTok, X, articles: any link works.'}
            </p>
          </div>
          {!isOnline && <p className={styles.hint}>You&apos;re offline. Connect to save a link.</p>}
          <div className={styles.actions}>
            <button type="submit" className={styles.primary} disabled={isSaving || text.trim() === '' || !isOnline}>
              {isSaving ? 'Saving…' : 'Save link'}
            </button>
            <button type="button" className={styles.secondary} onClick={() => onNext(false)}>
              I&apos;ll do this later
            </button>
          </div>
        </form>
      )}
    </>
  );
}

/** The first Save as the AI works on it, then where it went and what it's about. */
function FirstSavePreview({ save, emoji }: { save: Save; emoji: string | null }) {
  const platform = getPlatformMeta(save.platform);
  const [hasImageFailed, setHasImageFailed] = useState(false);
  const isSorting = save.processing_status === 'pending' || save.processing_status === 'processing';
  const hasFailed = save.processing_status === 'failed';
  const title = save.title?.trim() || hostnameOf(save.url);

  return (
    <article className={styles.preview} aria-busy={isSorting}>
      <div
        className={styles.thumb}
        style={{ background: `linear-gradient(135deg, ${platform.gradient[0]}, ${platform.gradient[1]})` }}
      >
        {save.thumbnail_url && !hasImageFailed ? (
          // Thumbnails come from any platform's CDN, so a plain <img> rather than next/image.
          <img
            className={styles.image}
            src={save.thumbnail_url}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setHasImageFailed(true)}
          />
        ) : (
          <span className={styles.thumbIcon} aria-hidden="true">
            {platform.icon}
          </span>
        )}
      </div>
      <div className={styles.previewBody}>
        <p className={styles.previewSource}>
          {platform.label} · {hostnameOf(save.url)}
        </p>
        <h2 className={styles.previewTitle}>{title}</h2>
        <div aria-live="polite">
          {isSorting ? (
            <p className={styles.sorting}>
              <span className={styles.spinner} aria-hidden="true" /> Sorting with AI…
            </p>
          ) : hasFailed ? (
            <p className={styles.previewNote}>
              Oshi couldn&apos;t read this link. It&apos;s in your Library, where you can try again.
            </p>
          ) : (
            <>
              {save.category && (
                <p className={styles.sorted}>
                  Sorted into{' '}
                  <span className={styles.categoryChip}>
                    {emoji && <span aria-hidden="true">{emoji} </span>}
                    {save.category.name}
                  </span>
                </p>
              )}
              {save.summary && <p className={styles.summary}>{save.summary}</p>}
            </>
          )}
        </div>
      </div>
    </article>
  );
}

// ── 3. The phone app ─────────────────────────────────────────────────────────

function PhoneAppStep({ headingRef, email, onNext }: StepProps & { email: string | null }) {
  return (
    <>
      <StepHeading headingRef={headingRef} icon="📱" title="Get the Oshi phone app">
        Save from any app&apos;s Share button, and get your reminders as notifications. Sign in with{' '}
        {email ? <strong>{email}</strong> : 'this account'} and everything&apos;s already there.
      </StepHeading>

      <div className={styles.form}>
        <div className={styles.appBox}>
          <AppQrCode className={styles.qr} />
          <div className={styles.appLinks}>
            <StoreLinks size="large" />
          </div>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.primary} onClick={() => onNext(true)}>
            Go to my Library
          </button>
        </div>
      </div>
    </>
  );
}
