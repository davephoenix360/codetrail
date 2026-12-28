/**
 * Streak broken — fires at the user's checkInTime once the grace period
 * has run out (see ../streak.ts).
 *
 * Idempotency: one message per broken streak. If we've sent one since the
 * last ship, that break has already been announced.
 *
 * Open question in design doc: would the morning be better, so they have
 * all day to recover?
 */

import type { EligibilityResult, NotificationSettings } from '../types';
import { streakBrokenCopy } from '../copy';
import { daysBetween, isCheckInHour, localDateString } from '../time';

/** First day after the grace period, plus one in case a run was missed. */
const MAX_DAYS_SINCE_SHIP = 4;

export function evaluateStreakBroken(
  user: NotificationSettings,
  now: Date,
): EligibilityResult {
  if (!user.prefs.streakBroken) {
    return { eligible: false, reason: 'streakBroken disabled' };
  }
  if (!user.expoPushToken) {
    return { eligible: false, reason: 'no push token' };
  }
  if (user.prefs.lowNoiseMode) {
    return { eligible: false, reason: 'lowNoiseMode' };
  }

  if (user.brokenStreakLength === 0 || !user.lastShipDate) {
    return { eligible: false, reason: 'no newly broken streak' };
  }
  // Older breaks are stale news; welcome-back covers longer absences.
  if (daysBetween(user.lastShipDate, now, user.timezone) > MAX_DAYS_SINCE_SHIP) {
    return { eligible: false, reason: 'streak broke too long ago' };
  }
  if (
    user.lastSentAt.broken &&
    localDateString(new Date(user.lastSentAt.broken), user.timezone) > user.lastShipDate
  ) {
    return { eligible: false, reason: 'already announced' };
  }
  if (!isCheckInHour(user, now)) {
    return { eligible: false, reason: 'outside checkInTime window' };
  }

  return {
    eligible: true,
    notification: streakBrokenCopy(user.brokenStreakLength),
  };
}
