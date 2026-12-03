'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  CATEGORY_NAME_MAX,
  DEFAULT_CATEGORY_EMOJI,
  EMOJI_CHOICES,
  isOtherCategory,
  nameProblem,
  pickEmoji,
} from '@/lib/categoryRules';
import analytics from '@/lib/analytics';
import type { CategoryOutcome } from '@/lib/libraryStore';
import { FREE_CUSTOM_CATEGORY_LIMIT } from '@/lib/limits';
import type { Category } from '@/lib/types';
import styles from './CategoryDialogs.module.css';

/** Open as a modal on mount; Esc and the × close it unless `isBusy`. */
function useModal(): React.RefObject<HTMLDialogElement | null> {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-first-field]')?.focus();
    // No close() on cleanup: unmounting removes it (see AddLinksDialog).
  }, []);
  return ref;
}

// ── New or edit ──────────────────────────────────────────────────────────────

interface CategoryFormDialogProps {
  /** null: a new Category */
  category: Category | null;
  categories: Category[];
  /** Free plan: how many more can be made; null: no limit (or not known yet) */
  categoriesLeft: number | null;
  isOnline: boolean;
  onSubmit: (name: string, emoji: string) => Promise<CategoryOutcome>;
  onDone: (category: Category) => void;
  onClose: () => void;
}

/**
 * Make a Category, or change one's name and emoji (#17). On the Free plan with
 * no custom Categories left it explains the limit instead of showing the form.
 */
export function CategoryFormDialog(props: CategoryFormDialogProps) {
  const { category, categories, onClose } = props;
  const ids = useId();
  const dialogRef = useModal();
  const isNew = category === null;
  const isOther = category !== null && isOtherCategory(category);
  const [name, setName] = useState(category?.name ?? '');
  const [emoji, setEmoji] = useState(category?.emoji || DEFAULT_CATEGORY_EMOJI);
  const [typedEmoji, setTypedEmoji] = useState('');
  const [hasTriedSubmit, setHasTriedSubmit] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverLimitMessage, setServerLimitMessage] = useState<string | null>(null);
  // Decided when it opens: a Category made on another device mid-typing
  // doesn't swap the form away (the server still refuses one too many).
  const [wasFullWhenOpened] = useState(props.categoriesLeft === 0);

  const isAtLimit = isNew && (wasFullWhenOpened || serverLimitMessage !== null);
  // Checked only when the name changes, as on the server, so an old duplicate never blocks an emoji change.
  const isKeepingName = isOther || (!isNew && name.trim() === category.name);
  const problem = isKeepingName ? null : nameProblem(name, categories, category?.id ?? null);
  // "Give it a name" waits for a try; a clash or a too-long name shows as it's typed.
  const shownProblem = problem && (hasTriedSubmit || name.trim() !== '') ? problem : null;
  const isUnchanged = !isNew && name.trim() === category.name && emoji === (category.emoji || DEFAULT_CATEGORY_EMOJI);

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setHasTriedSubmit(true);
    if (problem || isBusy || !props.isOnline) return;
    if (isUnchanged) {
      onClose();
      return;
    }
    setIsBusy(true);
    setError(null);
    const outcome = await props.onSubmit(isOther ? category.name : name.trim(), emoji);
    setIsBusy(false);
    if (outcome.kind === 'done') props.onDone(outcome.category);
    else if (outcome.kind === 'limit') setServerLimitMessage(outcome.message);
    else setError(outcome.message);
  }

  const title = isNew ? 'New Category' : isOther ? 'Edit “Other”' : 'Edit Category';

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={`${ids}-title`}
      onCancel={(event) => {
        if (isBusy) event.preventDefault();
      }}
      onClose={onClose}
    >
      <div className={styles.header}>
        <h2 id={`${ids}-title`} className={styles.title}>
          {isAtLimit ? 'Unlimited Categories come with Pro' : title}
        </h2>
        <button type="button" className={styles.close} onClick={onClose} aria-label="Close" disabled={isBusy}>
          ×
        </button>
      </div>

      {isAtLimit ? (
        <LimitBody
          customCount={categories.filter((c) => !c.is_system_default).length}
          serverMessage={serverLimitMessage}
          onClose={onClose}
        />
      ) : (
        <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate>
          <div className={styles.body}>
            <div className={styles.nameRow}>
              <span className={styles.emojiTile} aria-hidden="true">
                {emoji}
              </span>
              <div className={styles.field}>
                <label className={styles.label} htmlFor={`${ids}-name`}>
                  Name
                </label>
                <input
                  id={`${ids}-name`}
                  className={styles.input}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={CATEGORY_NAME_MAX}
                  readOnly={isOther}
                  placeholder="e.g. Recipes to try"
                  autoComplete="off"
                  aria-invalid={shownProblem ? true : undefined}
                  aria-describedby={shownProblem ? `${ids}-problem` : isOther ? `${ids}-other` : undefined}
                  {...(isOther ? {} : { 'data-first-field': '' })}
                />
                {shownProblem && (
                  <p id={`${ids}-problem`} className={styles.problem}>
                    {shownProblem}
                  </p>
                )}
                {isOther && (
                  <p id={`${ids}-other`} className={styles.hint}>
                    “Other” keeps its name: Oshi puts Saves here when nothing else fits, and a deleted
                    Category&apos;s Saves move here.
                  </p>
                )}
              </div>
            </div>

            <fieldset className={styles.emojiField}>
              <legend className={styles.label}>Emoji</legend>
              <div className={styles.emojiGrid}>
                {EMOJI_CHOICES.map((choice) => (
                  <button
                    key={choice}
                    type="button"
                    className={styles.emojiChoice}
                    aria-pressed={emoji === choice}
                    onClick={() => {
                      setEmoji(choice);
                      setTypedEmoji('');
                    }}
                    {...(isOther && choice === EMOJI_CHOICES[0] ? { 'data-first-field': '' } : {})}
                  >
                    {choice}
                  </button>
                ))}
              </div>
              <label className={styles.ownEmoji}>
                <span>Or type one</span>
                <input
                  className={`${styles.input} ${styles.ownEmojiInput}`}
                  value={typedEmoji}
                  onChange={(e) => {
                    setTypedEmoji(e.target.value);
                    const picked = pickEmoji(e.target.value);
                    if (picked) setEmoji(picked);
                  }}
                  maxLength={16}
                  autoComplete="off"
                  aria-label="Type an emoji"
                />
              </label>
            </fieldset>

            {isNew && (
              <div className={styles.note}>
                <p>Oshi&apos;s AI will start sorting matching links into it.</p>
                {props.categoriesLeft !== null && props.categoriesLeft > 0 && (
                  <p>
                    Free plan: {props.categoriesLeft} of {FREE_CUSTOM_CATEGORY_LIMIT} custom Categories left. The ones
                    you started with don&apos;t count.
                  </p>
                )}
              </div>
            )}
            {!props.isOnline && (
              <p className={styles.offline}>You&apos;re offline. Categories can be changed once you&apos;re back online.</p>
            )}
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
          </div>

          <div className={styles.footer}>
            <button type="button" className={styles.secondary} onClick={onClose} disabled={isBusy}>
              Cancel
            </button>
            <button type="submit" className={styles.primary} disabled={isBusy || !props.isOnline}>
              {isBusy ? (isNew ? 'Creating…' : 'Saving…') : isNew ? 'Create Category' : 'Save changes'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}

function LimitBody({
  customCount,
  serverMessage,
  onClose,
}: {
  customCount: number;
  serverMessage: string | null;
  onClose: () => void;
}) {
  // Our own words when the count agrees with the server; its message if not.
  const message =
    serverMessage && customCount < FREE_CUSTOM_CATEGORY_LIMIT
      ? serverMessage
      : `You have ${customCount} custom Categories, and the Free plan allows ${FREE_CUSTOM_CATEGORY_LIMIT}. The Categories Oshi started you with don't count.`;
  // The web's paywall for Categories, for now (#21). Once per showing.
  const hasReported = useRef(false);
  useEffect(() => {
    if (hasReported.current) return;
    hasReported.current = true;
    analytics.paywallViewed('category_limit');
  }, []);
  return (
    <>
      <div className={styles.body}>
        <p className={styles.limitText} role="alert">
          {message}
        </p>
        <p className={styles.hint}>
          Delete one of yours to make room, or upgrade to Oshi Pro in the phone app for unlimited Categories.
        </p>
      </div>
      <div className={styles.footer}>
        <button type="button" className={styles.primary} onClick={onClose} data-first-field="">
          OK
        </button>
      </div>
    </>
  );
}

// ── Delete ───────────────────────────────────────────────────────────────────

interface DeleteCategoryDialogProps {
  category: Category;
  onConfirm: () => void;
  onClose: () => void;
}

/** The phone's confirmation (PRD §3.7.3): its Saves move to Other. */
export function DeleteCategoryDialog({ category, onConfirm, onClose }: DeleteCategoryDialogProps) {
  const ids = useId();
  const dialogRef = useModal();
  const count = category.total_count;

  return (
    <dialog
      ref={dialogRef}
      className={`${styles.dialog} ${styles.small}`}
      aria-labelledby={`${ids}-title`}
      aria-describedby={`${ids}-text`}
      onClose={onClose}
    >
      <div className={styles.header}>
        <h2 id={`${ids}-title`} className={styles.title}>
          Delete “{category.name}”?
        </h2>
      </div>
      <div className={styles.body}>
        <p id={`${ids}-text`} className={styles.confirmText}>
          {count === 0
            ? 'It has no Saves. '
            : `${count === 1 ? 'Its 1 Save' : `All ${count} of its Saves`} will move to Other. `}
          Oshi&apos;s AI will stop sorting links into it. This can&apos;t be undone.
        </p>
      </div>
      <div className={styles.footer}>
        {/* The safe choice has the focus. */}
        <button type="button" className={styles.secondary} onClick={onClose} data-first-field="">
          Cancel
        </button>
        <button type="button" className={styles.danger} onClick={onConfirm}>
          Delete Category
        </button>
      </div>
    </dialog>
  );
}
