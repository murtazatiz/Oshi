'use client';

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './CategoryMenu.module.css';

export interface CategoryMenuItem {
  label: string;
  onSelect: () => void;
  isDisabled?: boolean;
  isDanger?: boolean;
}

interface CategoryMenuProps {
  /** Names the button for screen readers: "Options for <name>" */
  categoryName: string;
  items: CategoryMenuItem[];
  isDisabled: boolean;
  /** Tells the row to keep its button showing while the menu is open */
  onOpenChange: (isOpen: boolean) => void;
}

const MENU_GAP = 4;

/**
 * The "⋯" button on a sidebar Category and the menu it opens (#17). A menu
 * button in the WAI-ARIA sense: arrows move, Enter chooses, Esc closes and
 * goes back to the button. The menu is drawn over the page (a portal), so the
 * sidebar's scrolling never clips it.
 */
export function CategoryMenu({ categoryName, items, isDisabled, onOpenChange }: CategoryMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  function open(): void {
    setIsOpen(true);
    onOpenChange(true);
  }

  function close(returnFocus: boolean): void {
    setIsOpen(false);
    setPosition(null);
    onOpenChange(false);
    if (returnFocus) buttonRef.current?.focus();
  }

  // Place it under the button, right edges lined up; above it if there's no room below.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const button = buttonRef.current?.getBoundingClientRect();
    const menu = menuRef.current?.getBoundingClientRect();
    if (!button || !menu) return;
    const fitsBelow = button.bottom + MENU_GAP + menu.height <= window.innerHeight - MENU_GAP;
    setPosition({
      top: fitsBelow ? button.bottom + MENU_GAP : Math.max(MENU_GAP, button.top - MENU_GAP - menu.height),
      left: Math.min(Math.max(MENU_GAP, button.right - menu.width), window.innerWidth - menu.width - MENU_GAP),
    });
  }, [isOpen]);

  // Into the menu once it's placed (a hidden element can't take the focus).
  const isPlaced = position !== null;
  useEffect(() => {
    if (isPlaced) menuRef.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus();
  }, [isPlaced]);

  // A click elsewhere, scrolling or resizing closes it.
  const closeQuietly = useEffectEvent(() => close(false));
  useEffect(() => {
    if (!isOpen) return;
    function onPointerDown(event: PointerEvent): void {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      closeQuietly();
    }
    function onScrollOrResize(event: Event): void {
      if (event.type === 'scroll' && menuRef.current?.contains(event.target as Node)) return;
      closeQuietly();
    }
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [isOpen]);

  function handleMenuKeys(event: React.KeyboardEvent<HTMLDivElement>): void {
    const menuItems = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];
    const index = menuItems.indexOf(document.activeElement as HTMLElement);
    const focusAt = (i: number) => menuItems[(i + menuItems.length) % menuItems.length]?.focus();
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusAt(index + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusAt(index - 1);
        break;
      case 'Home':
        event.preventDefault();
        focusAt(0);
        break;
      case 'End':
        event.preventDefault();
        focusAt(menuItems.length - 1);
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        close(true);
        break;
      case 'Tab':
        close(false);
        break;
    }
  }

  function choose(item: CategoryMenuItem): void {
    if (item.isDisabled) return;
    close(true);
    item.onSelect();
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={styles.trigger}
        aria-label={`Options for ${categoryName}`}
        title="Options"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        data-open={isOpen || undefined}
        disabled={isDisabled}
        onClick={() => (isOpen ? close(true) : open())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !isOpen) {
            event.preventDefault();
            open();
          }
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="3" cy="8" r="1.6" fill="currentColor" />
          <circle cx="8" cy="8" r="1.6" fill="currentColor" />
          <circle cx="13" cy="8" r="1.6" fill="currentColor" />
        </svg>
      </button>
      {isOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`${categoryName} options`}
            className={styles.menu}
            style={position ? { top: position.top, left: position.left } : { visibility: 'hidden', top: 0, left: 0 }}
            onKeyDown={handleMenuKeys}
          >
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={styles.item}
                data-danger={item.isDanger || undefined}
                aria-disabled={item.isDisabled || undefined}
                onClick={() => choose(item)}
              >
                {item.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
