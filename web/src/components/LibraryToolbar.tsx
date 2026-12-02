'use client';

import { useId, useRef, useState } from 'react';
import { SORT_OPTIONS, STATUS_OPTIONS, type SortOption, type ViewMode } from '@/lib/libraryFilter';
import { getPlatformMeta, PLATFORM_META, type Platform } from '@/lib/platforms';
import type { SaveStatus } from '@/lib/types';
import { SEARCH_INPUT_ID } from '@/lib/useLibraryShortcuts';
import styles from './LibraryToolbar.module.css';

export interface LibraryToolbarProps {
  searchQuery: string;
  onSearch: (query: string) => void;
  /** Platforms that appear in the Library, so the filter only offers useful ones */
  platformsInLibrary: string[];
  platformFilter: string[];
  onPlatformFilter: (platforms: string[]) => void;
  statusFilter: SaveStatus[];
  onStatusFilter: (statuses: SaveStatus[]) => void;
  /** Clear the status and platform choices (not the search) */
  onClearFilters: () => void;
  sort: SortOption;
  onSort: (sort: SortOption) => void;
  isSorting: boolean;
  viewMode: ViewMode;
  onViewMode: (viewMode: ViewMode) => void;
}

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** Search, filters, sort and grid/list above the Library (#16). */
export function LibraryToolbar(props: LibraryToolbarProps) {
  const ids = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const [areFiltersOpen, setAreFiltersOpen] = useState(false);
  const activeFilterCount = props.platformFilter.length + props.statusFilter.length;
  const platformOrder = Object.keys(PLATFORM_META) as Platform[];
  const platforms = [...new Set([...props.platformsInLibrary, ...props.platformFilter])].sort(
    (a, b) => platformOrder.indexOf(a as Platform) - platformOrder.indexOf(b as Platform),
  );

  return (
    <div className={styles.toolbar}>
      <div className={styles.row}>
        <div className={styles.search}>
          <SearchIcon />
          <input
            ref={searchRef}
            id={SEARCH_INPUT_ID}
            className={styles.searchInput}
            type="search"
            placeholder="Search titles, summaries, notes and tags"
            aria-label="Search your Library"
            value={props.searchQuery}
            onChange={(e) => props.onSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && props.searchQuery) {
                e.preventDefault();
                props.onSearch('');
              }
            }}
          />
          {props.searchQuery && (
            <button
              type="button"
              className={styles.clearSearch}
              aria-label="Clear search"
              title="Clear search (Esc)"
              onClick={() => {
                props.onSearch('');
                searchRef.current?.focus();
              }}
            >
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </button>
          )}
        </div>

        <button
          type="button"
          className={styles.control}
          aria-expanded={areFiltersOpen}
          aria-controls={`${ids}-filters`}
          data-active={activeFilterCount > 0 || undefined}
          onClick={() => setAreFiltersOpen((open) => !open)}
        >
          Filter{activeFilterCount > 0 && <span className={styles.count}>{activeFilterCount}</span>}
        </button>

        <label className={styles.sort}>
          <span className={styles.visuallyHidden}>Sort</span>
          <select
            className={styles.control}
            value={props.sort}
            onChange={(e) => props.onSort(e.target.value as SortOption)}
            aria-busy={props.isSorting}
          >
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          {/* Always there, so the controls don't shift when it shows */}
          <span className={styles.spinner} data-visible={props.isSorting || undefined} aria-hidden="true" />
        </label>

        <div className={styles.viewToggle} role="group" aria-label="View">
          <button
            type="button"
            className={styles.viewButton}
            aria-pressed={props.viewMode === 'grid'}
            aria-label="Grid"
            title="Grid"
            onClick={() => props.onViewMode('grid')}
          >
            <GridIcon />
          </button>
          <button
            type="button"
            className={styles.viewButton}
            aria-pressed={props.viewMode === 'list'}
            aria-label="List"
            title="List"
            onClick={() => props.onViewMode('list')}
          >
            <ListIcon />
          </button>
        </div>
      </div>

      <div id={`${ids}-filters`} className={styles.filters} hidden={!areFiltersOpen}>
        <fieldset className={styles.group}>
          <legend className={styles.legend}>Status</legend>
          {STATUS_OPTIONS.map((o) => (
            <button
              key={o.value}
              type="button"
              className={styles.chip}
              aria-pressed={props.statusFilter.includes(o.value)}
              onClick={() => props.onStatusFilter(toggle(props.statusFilter, o.value))}
            >
              {o.label}
            </button>
          ))}
        </fieldset>
        {platforms.length > 0 && (
          <fieldset className={styles.group}>
            <legend className={styles.legend}>Platform</legend>
            {platforms.map((p) => {
              const meta = getPlatformMeta(p);
              return (
                <button
                  key={p}
                  type="button"
                  className={styles.chip}
                  aria-pressed={props.platformFilter.includes(p)}
                  onClick={() => props.onPlatformFilter(toggle(props.platformFilter, p))}
                >
                  <span aria-hidden="true">{meta.icon}</span> {meta.label}
                </button>
              );
            })}
          </fieldset>
        )}
        {activeFilterCount > 0 && (
          <button type="button" className={styles.clear} onClick={props.onClearFilters}>
            Clear filters
          </button>
        )}
      </div>
    </div>
  );
}

function SearchIcon() {
  return (
    <svg className={styles.searchIcon} width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="7.5" cy="7.5" r="5.25" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M11.5 11.5L16 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function GridIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <rect x="2" y="2" width="6" height="6" rx="1.5" fill="currentColor" />
      <rect x="10" y="2" width="6" height="6" rx="1.5" fill="currentColor" />
      <rect x="2" y="10" width="6" height="6" rx="1.5" fill="currentColor" />
      <rect x="10" y="10" width="6" height="6" rx="1.5" fill="currentColor" />
    </svg>
  );
}

function ListIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <rect x="2" y="3" width="14" height="3" rx="1.5" fill="currentColor" />
      <rect x="2" y="7.5" width="14" height="3" rx="1.5" fill="currentColor" />
      <rect x="2" y="12" width="14" height="3" rx="1.5" fill="currentColor" />
    </svg>
  );
}
