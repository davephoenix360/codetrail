/**
 * Daily check-in notification — fires at the user's local checkInTime
 * (default 20:00) once per user-local day, if they haven't shipped yet.
 *
 * Idempotency: skip if we already sent today in the user's timezone.
 */

import type { EligibilityResult, NotificationSettings } from '../types';
import { dailyCheckInCopy } from '../copy';
import { isCheckInHour, localDateString } from '../time';

export function evaluateDailyCheckIn(
  user: NotificationSettings,
  now: Date,
): EligibilityResult {
  if (!user.prefs.dailyCheckIn) {
    return { eligible: false, reason: 'dailyCheckIn disabled' };
  }
  if (!user.expoPushToken) {
    return { eligible: false, reason: 'no push token' };
  }
  if (user.prefs.lowNoiseMode) {
    return { eligible: false, reason: 'lowNoiseMode' };
  }

  // The cron runs hourly, so match on the hour of checkInTime.
  if (!isCheckInHour(user, now)) {
    return { eligible: false, reason: 'outside checkInTime window' };
  }

  const today = localDateString(now, user.timezone);
  if (user.lastShipDate === today) {
    return { eligible: false, reason: 'already shipped today' };
  }
  if (user.lastSentAt.dailyCheckIn) {
    const lastSentDay = localDateString(
      new Date(user.lastSentAt.dailyCheckIn),
      user.timezone,
    );
    if (lastSentDay === today) {
      return { eligible: false, reason: 'already sent today' };
    }
  }

  return {
    eligible: true,
    notification: dailyCheckInCopy(user.streakCurrent),
  };
}
