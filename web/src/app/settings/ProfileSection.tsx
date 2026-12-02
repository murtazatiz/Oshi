'use client';

import { useId, useRef, useState } from 'react';
import { Avatar } from '@/components/Avatar';
import { AvatarError, prepareAvatar } from '@/lib/avatar';
import { useLibraryStore } from '@/lib/libraryStore';
import { daysLabel } from '@/lib/streak';
import type { Profile } from '@/lib/types';
import styles from './settings.module.css';

/** The server's longest display name (PATCH /users/me). */
const NAME_MAX = 100;

type Status = { kind: 'idle' } | { kind: 'busy' } | { kind: 'saved' } | { kind: 'error'; message: string };

/** Name and photo (#18): the same ones the phone app shows. */
export function ProfileSection({ profile, isOnline }: { profile: Profile; isOnline: boolean }) {
  const ids = useId();
  const saveDisplayName = useLibraryStore((s) => s.saveDisplayName);
  const uploadAvatar = useLibraryStore((s) => s.uploadAvatar);
  const fileRef = useRef<HTMLInputElement>(null);

  const savedName = profile.display_name ?? '';
  // Only what's being typed is kept here, so a change from the phone shows when nothing is.
  const [draftName, setDraftName] = useState<string | null>(null);
  const [nameStatus, setNameStatus] = useState<Status>({ kind: 'idle' });
  const [photoStatus, setPhotoStatus] = useState<Status>({ kind: 'idle' });

  const name = draftName ?? savedName;
  const trimmed = name.trim();
  const nameProblem = draftName !== null && trimmed === '' ? 'Your name can’t be empty.' : null;
  const isNameChanged = draftName !== null && trimmed !== savedName;
  const canSaveName = isNameChanged && !nameProblem && isOnline && nameStatus.kind !== 'busy';
  const isUploading = photoStatus.kind === 'busy';

  async function handleNameSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!canSaveName) return;
    setNameStatus({ kind: 'busy' });
    const outcome = await saveDisplayName(trimmed);
    if (outcome.kind === 'done') {
      setDraftName(null);
      setNameStatus({ kind: 'saved' });
    } else {
      setNameStatus({ kind: 'error', message: outcome.message });
    }
  }

  async function handlePhoto(event: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = ''; // The same file can be chosen again after a failure.
    if (!file) return;
    setPhotoStatus({ kind: 'busy' });
    try {
      const photo = await prepareAvatar(file);
      const outcome = await uploadAvatar(photo);
      setPhotoStatus(outcome.kind === 'done' ? { kind: 'saved' } : { kind: 'error', message: outcome.message });
    } catch (err) {
      setPhotoStatus({
        kind: 'error',
        message: err instanceof AvatarError ? err.message : "Couldn't prepare that photo. Please try another one.",
      });
    }
  }

  return (
    <section className={styles.section} aria-labelledby={`${ids}-title`}>
      <h2 id={`${ids}-title`} className={styles.sectionTitle}>
        Profile
      </h2>

      <div className={styles.profile}>
        <div className={styles.photo}>
          <span className={styles.photoFrame} data-busy={isUploading || undefined}>
            <Avatar size="large" name={savedName || profile.email} url={profile.avatar_url} />
          </span>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => fileRef.current?.click()}
            disabled={!isOnline || isUploading}
          >
            {isUploading ? 'Uploading…' : profile.avatar_url ? 'Change photo' : 'Add photo'}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
            hidden
            aria-label="Choose a profile photo"
            onChange={(e) => void handlePhoto(e)}
          />
        </div>

        <form className={styles.nameForm} onSubmit={(e) => void handleNameSubmit(e)} noValidate>
          <label className={styles.fieldLabel} htmlFor={`${ids}-name`}>
            Name
          </label>
          <div className={styles.inlineField}>
            <input
              id={`${ids}-name`}
              className={styles.input}
              value={name}
              onChange={(e) => {
                setDraftName(e.target.value);
                setNameStatus({ kind: 'idle' });
              }}
              maxLength={NAME_MAX}
              placeholder="Your name"
              autoComplete="name"
              aria-invalid={nameProblem ? true : undefined}
              aria-describedby={`${ids}-name-note`}
            />
            <button type="submit" className={styles.primaryButton} disabled={!canSaveName}>
              {nameStatus.kind === 'busy' ? 'Saving…' : 'Save'}
            </button>
          </div>
          <p id={`${ids}-name-note`} className={nameProblem || nameStatus.kind === 'error' ? styles.problem : styles.hint} role="status">
            {nameProblem ??
              (nameStatus.kind === 'error'
                ? nameStatus.message
                : nameStatus.kind === 'saved'
                  ? 'Saved. It shows in the phone app too.'
                  : 'Your name and photo show in the phone app too.')}
          </p>
        </form>
      </div>

      <p className={styles.streakLine}>
        {profile.streak_count > 0 ? (
          <>
            <span aria-hidden="true">🔥</span> Streak: <strong>{daysLabel(profile.streak_count)}</strong> in a row with a
            Save opened, here or on the phone.
          </>
        ) : (
          'Open a Save today to start a Streak. It counts here and on the phone.'
        )}
      </p>

      {photoStatus.kind === 'error' && (
        <p className={styles.problem} role="alert">
          {photoStatus.message}
        </p>
      )}
      {photoStatus.kind === 'saved' && (
        <p className={styles.hint} role="status">
          New photo saved.
        </p>
      )}
    </section>
  );
}
