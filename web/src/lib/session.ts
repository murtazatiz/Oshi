'use client';

import analytics from './analytics';
import { getSupabase } from './supabase/client';
import { useLibraryStore } from './libraryStore';
import { resetPresence } from './presence';

/**
 * Sign this browser out and forget everything it held (#19).
 *
 * `everywhere: false` (Sign out) ends only this browser's session. Supabase's
 * own default is every device, which would also sign the person out of the
 * phone app within the hour. `everywhere: true` is for deleting the account.
 */
export async function signOutOfWeb({ everywhere }: { everywhere: boolean }): Promise<void> {
  const supabase = getSupabase();
  // Before the reset below, which forgets the account (and analytics with it).
  analytics.accountSignedOut();
  try {
    await supabase.auth.signOut({ scope: everywhere ? 'global' : 'local' });
  } finally {
    // Removing the channel (on unmount) stops events; this closes the socket too.
    void supabase.realtime.disconnect();
    useLibraryStore.getState().reset();
    resetPresence();
  }
}
