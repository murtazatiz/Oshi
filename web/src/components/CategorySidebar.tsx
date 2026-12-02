'use client';

import type { Category } from '@/lib/types';
import styles from './CategorySidebar.module.css';

interface CategorySidebarProps {
  categories: Category[];
  totalSaves: number;
  activeCategoryId: string | null;
  onSelect: (categoryId: string | null) => void;
}

/** The Category list on the left of the Library. `null` means "All saves". */
export function CategorySidebar({ categories, totalSaves, activeCategoryId, onSelect }: CategorySidebarProps) {
  return (
    <nav className={styles.sidebar} aria-label="Categories">
      <ul className={styles.list}>
        <li>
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
        {categories.map((category) => (
          <li key={category.id}>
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
          </li>
        ))}
      </ul>
    </nav>
  );
}
