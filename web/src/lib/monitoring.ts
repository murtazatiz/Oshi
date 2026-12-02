/**
 * Starts error reporting and usage analytics (#21) and keeps both following
 * the signed-in account: its id, plan and analytics choice come from the
 * profile in the Library store, which Library and Settings load and which
 * Settings' Privacy switch changes. Signing out resets the store, and with it
 * both services.
 *
 * Called once, from src/instrumentation-client.ts, before the page starts.
 */
import { syncAnalyticsAccount } from './analytics';
import { setErrorUser, startErrorReporting } from './errorReporting';
import { useLibraryStore } from './libraryStore';
import type { Profile } from './types';

let isStarted = false;

function follow(profile: Profile | null): void {
  syncAnalyticsAccount(profile);
  setErrorUser(profile?.id ?? null);
}

export function startMonitoring(): void {
  if (isStarted || typeof window === 'undefined') return;
  isStarted = true;
  startErrorReporting();
  let current = useLibraryStore.getState().profile;
  follow(current);
  useLibraryStore.subscribe((state) => {
    if (state.profile === current) return;
    current = state.profile;
    follow(current);
  });
}
