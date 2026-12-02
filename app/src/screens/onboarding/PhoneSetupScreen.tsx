/**
 * PhoneSetupScreen — the phone-only onboarding steps, for an account that
 * started somewhere else (#12).
 *
 * Signing in on the phone skips onboarding, so someone who signed up on the
 * web app would never add Oshi to the share sheet or allow notifications, and
 * would never get reminders. RootNavigator shows this screen instead of the
 * Library while `authStore.needsPhoneSetup` is set (only right after signing
 * in to an account with no push token): the share sheet guide first, then the
 * notification request, whose "Allow" registers the push token. Skip moves on;
 * finishing the second step opens the Library.
 */
import React, { useState } from 'react';

import { useAuthStore } from '../../store/authStore';
import StepShareSheet from './StepShareSheet';
import StepNotificationPerm from './StepNotificationPerm';

export default function PhoneSetupScreen(): React.JSX.Element {
  const [isOnNotifications, setIsOnNotifications] = useState(false);
  const finishPhoneSetup = useAuthStore((s) => s.finishPhoneSetup);

  if (!isOnNotifications) {
    const toNotifications = (): void => setIsOnNotifications(true);
    return <StepShareSheet onNext={toNotifications} onSkip={toNotifications} />;
  }
  return <StepNotificationPerm onNext={finishPhoneSetup} onSkip={finishPhoneSetup} />;
}
