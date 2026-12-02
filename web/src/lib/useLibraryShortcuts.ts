'use client';

/**
 * The Library's keyboard shortcuts (#22). One listener on the document; the
 * keys and what they do are in SHORTCUTS, which the help overlay lists.
 *
 * A shortcut never fires while the person is typing (text fields, selects,
 * editable text), with Ctrl, ⌘ or Alt held (those belong to the browser), or
 * while a dialog or menu is open (it has its own keys).
 *
 * "The current Save" is the card with keyboard focus, or else the one open
 * in the reading panel. Moving with j/k follows the cards as they appear on
 * screen, so it always matches the open Category, search, filters and sort.
 */
import { useEffect } from 'react';
import { selectCheckedSaves, useLibraryStore } from './libraryStore';
import type { SaveStatus } from './types';

export interface Shortcut {
  keys: string[];
  label: string;
}

export const SHORTCUTS: Shortcut[] = [
  { keys: ['/'], label: 'Search your Library' },
  { keys: ['j'], label: 'Next Save' },
  { keys: ['k'], label: 'Previous Save' },
  { keys: ['o', 'Enter'], label: 'Open the Save' },
  { keys: ['Esc'], label: 'Close the Save, or clear the selection' },
  { keys: ['d'], label: 'Mark done (again: back to unread)' },
  { keys: ['s'], label: 'Skip (again: back to unread)' },
  { keys: ['x'], label: 'Select or unselect the Save' },
  { keys: ['z'], label: 'Undo' },
  { keys: ['?'], label: 'Show these shortcuts' },
];

/** The search box's id, for "/" (components/LibraryToolbar.tsx). */
export const SEARCH_INPUT_ID = 'library-search';

/** Inputs that take typing; tick boxes and buttons don't. */
const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(target.type);
}

/** The cards in the order they're on screen. */
function cards(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-save-list] [data-save-id]')];
}

function focusedCard(): HTMLElement | null {
  const card = document.activeElement?.closest<HTMLElement>('[data-save-id]') ?? null;
  return card?.closest('[data-save-list]') ? card : null;
}

function currentSaveId(): string | null {
  return focusedCard()?.dataset['saveId'] ?? useLibraryStore.getState().selectedSaveId;
}

/** The nearest card in the row above or below, closest to the same column. */
function cardInRow(all: HTMLElement[], from: HTMLElement, direction: 1 | -1): HTMLElement | undefined {
  const start = from.getBoundingClientRect();
  const centre = start.left + start.width / 2;
  const tops = all.map((c) => c.getBoundingClientRect().top);
  const rowTops = tops.filter((top) => (direction === 1 ? top > start.top + 1 : top < start.top - 1));
  if (rowTops.length === 0) return undefined;
  const rowTop = direction === 1 ? Math.min(...rowTops) : Math.max(...rowTops);
  let best: HTMLElement | undefined;
  let bestDistance = Infinity;
  all.forEach((card, i) => {
    if (Math.abs((tops[i] ?? 0) - rowTop) > 1) return;
    const box = card.getBoundingClientRect();
    const distance = Math.abs(box.left + box.width / 2 - centre);
    if (distance < bestDistance) {
      best = card;
      bestDistance = distance;
    }
  });
  return best;
}

/** Go to a card: with the panel open it shows that Save; otherwise the card takes focus. */
function goTo(card: HTMLElement | undefined): void {
  const id = card?.dataset['saveId'];
  if (!card || !id) return;
  const state = useLibraryStore.getState();
  if (state.selectedSaveId) {
    state.selectSave(id);
    card.scrollIntoView({ block: 'nearest' });
  } else {
    card.querySelector<HTMLElement>('[data-card-open]')?.focus();
  }
}

/** Next or previous card in screen order; from nowhere, the first or the last. */
function step(by: 1 | -1): void {
  const all = cards();
  const index = all.findIndex((c) => c.dataset['saveId'] === currentSaveId());
  if (index === -1) goTo(by === 1 ? all[0] : all[all.length - 1]);
  else goTo(all[Math.min(all.length - 1, Math.max(0, index + by))]);
}

/** d / s: the ticked Saves if any, else the current one (pressing again puts it back to unread). */
function markStatus(status: SaveStatus): void {
  const state = useLibraryStore.getState();
  if (!state.isOnline) return;
  if (selectCheckedSaves(state).length > 0) {
    void state.bulkSetStatus(status);
    return;
  }
  const id = currentSaveId();
  const save = id ? state.allSaves.find((sv) => sv.id === id) : undefined;
  if (!save) return;
  void state.setStatus(save.id, save.status === status ? 'unread' : status, { withUndo: true });
}

export function useLibraryShortcuts({ isEnabled, onShowHelp }: { isEnabled: boolean; onShowHelp: () => void }): void {
  useEffect(() => {
    if (!isEnabled) return;

    function onKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTyping(event.target)) return;
      if (document.querySelector('dialog[open]')) return;
      if (event.target instanceof Element && event.target.closest('[role="menu"]')) return;

      const { key } = event;
      // "?" needs Shift on most keyboards; every other shortcut is a plain key.
      if (key === '?') {
        event.preventDefault();
        onShowHelp();
        return;
      }
      if (event.shiftKey) return;

      const state = useLibraryStore.getState();
      const isRepeat = event.repeat;

      switch (key) {
        case '/': {
          const search = document.getElementById(SEARCH_INPUT_ID);
          if (!search) return;
          event.preventDefault();
          search.focus();
          return;
        }
        case 'j':
          event.preventDefault();
          step(1);
          return;
        case 'k':
          event.preventDefault();
          step(-1);
          return;
        case 'ArrowDown':
        case 'ArrowUp': {
          // Only from a card: otherwise the arrows scroll the page as usual.
          const from = focusedCard();
          if (!from) return;
          event.preventDefault();
          goTo(cardInRow(cards(), from, key === 'ArrowDown' ? 1 : -1));
          return;
        }
        case 'ArrowRight':
        case 'ArrowLeft': {
          const from = focusedCard();
          if (!from || !from.closest('[data-view="grid"]')) return;
          event.preventDefault();
          step(key === 'ArrowRight' ? 1 : -1);
          return;
        }
        case 'o': {
          const id = focusedCard()?.dataset['saveId'];
          if (!id || isRepeat) return;
          event.preventDefault();
          state.selectSave(id);
          return;
        }
        case 'Escape':
          // An open panel closes itself (SavePanel); otherwise Esc clears the ticks.
          if (state.selectedSaveId || selectCheckedSaves(state).length === 0) return;
          event.preventDefault();
          state.clearChecked();
          return;
        case 'd':
        case 's':
          if (isRepeat) return;
          event.preventDefault();
          markStatus(key === 'd' ? 'done' : 'skipped');
          return;
        case 'x': {
          const id = currentSaveId();
          if (!id || isRepeat) return;
          event.preventDefault();
          state.toggleChecked(id);
          return;
        }
        case 'z':
          if (isRepeat) return;
          event.preventDefault();
          void state.undo();
          return;
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isEnabled, onShowHelp]);
}
