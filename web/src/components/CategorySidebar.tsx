'use client';

import { useState } from 'react';
import { isOtherCategory } from '@/lib/categoryRules';
import type { Category } from '@/lib/types';
import { CategoryMenu } from './CategoryMenu';
import styles from './CategorySidebar.module.css';

interface CategorySidebarProps {
  categories: Category[];
  totalSaves: number;
  activeCategoryId: string | null;
  onSelect: (categoryId: string | null) => void;
  /** Making and changing Categories (#17); off while offline */
  canManage: boolean;
  /** Free plan with no custom Categories left: "New Category" says Pro */
  isAtCategoryLimit: boolean;
  onCreate: () => void;
  onEdit: (category: Category) => void;
  onMove: (category: Category, direction: 'up' | 'down') => void;
  onDelete: (category: Category) => void;
}

/** The Category list on the left of the Library. `null` means "All saves". */
export function CategorySidebar(props: CategorySidebarProps) {
  const { categories, totalSaves, activeCategoryId, onSelect } = props;
  const [menuOpenFor, setMenuOpenFor] = useState<string | null>(null);

  return (
    <nav className={styles.sidebar} aria-label="Categories">
      <ul className={styles.list}>
        <li className={styles.row} data-active={activeCategoryId === null || undefined}>
          <button
            type="button"
            className={styles.item}
            aria-current={activeCategoryId === null ? 'page' : undefined}
            onClick={() => onSelect(null)}
          >
            <span className={styles.emoji} aria-hidden="true">
              📚
            </span>
            <span className={styles.name}>All saves</span>
            <span className={styles.count}>{totalSaves}</span>
          </button>
        </li>
        {categories.map((category, index) => (
          <li
            key={category.id}
            className={styles.row}
            data-active={activeCategoryId === category.id || undefined}
            data-menu-open={menuOpenFor === category.id || undefined}
            data-manageable=""
          >
            <button
              type="button"
              className={styles.item}
              aria-current={activeCategoryId === category.id ? 'page' : undefined}
              onClick={() => onSelect(category.id)}
            >
              <span className={styles.emoji} aria-hidden="true">
                {category.emoji || '📁'}
              </span>
              <span className={styles.name}>{category.name}</span>
              <span className={styles.count} title={`${category.unread_count} unread of ${category.total_count}`}>
                {category.total_count}
              </span>
            </button>
            <span className={styles.more}>
              <CategoryMenu
                categoryName={category.name}
                isDisabled={!props.canManage}
                onOpenChange={(isOpen) => setMenuOpenFor(isOpen ? category.id : null)}
                items={[
                  { label: isOtherCategory(category) ? 'Change emoji' : 'Edit name and emoji', onSelect: () => props.onEdit(category) },
                  { label: 'Move up', onSelect: () => props.onMove(category, 'up'), isDisabled: index === 0 },
                  {
                    label: 'Move down',
                    onSelect: () => props.onMove(category, 'down'),
                    isDisabled: index === categories.length - 1,
                  },
                  ...(isOtherCategory(category)
                    ? []
                    : [{ label: 'Delete…', onSelect: () => props.onDelete(category), isDanger: true }]),
                ]}
              />
            </span>
          </li>
        ))}
        <li className={styles.row}>
          <button type="button" className={`${styles.item} ${styles.newItem}`} onClick={props.onCreate} disabled={!props.canManage}>
            <span className={styles.emoji} aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 14 14">
                <path d="M7 2v10M2 7h10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </span>
            <span className={styles.name}>New Category</span>
            {props.isAtCategoryLimit && <span className={styles.proBadge}>Pro</span>}
          </button>
        </li>
      </ul>
    </nav>
  );
}
