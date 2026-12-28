/**
 * Streak milestone — fires when the user's streak hits one of
 * {7, 14, 30, 60, 100, 365} for the first time. Idempotent via the
 * `milestonesCelebrated[]` array.
 *
 * Open question: should we run this in the morning (so the user has
 * all day to feel good about it) or at check-in time? Currently uses
 * check-in time, but morning might be better — flagged in design doc.
 */

import type { EligibilityResult, NotificationSettings } from '../types';
import { streakMilestoneCopy } from '../copy';
import { isCheckInHour } from '../time';

export const MILESTONES = [7, 14, 30, 60, 100, 365] as const;

export function evaluateStreakMilestone(
  user: NotificationSettings,
  now: Date,
): EligibilityResult {
  if (!user.prefs.streakMilestones) {
    return { eligible: false, reason: 'streakMilestones disabled' };
  }
  if (!user.expoPushToken) {
    return { eligible: false, reason: 'no push token' };
  }
  // Milestones fire even in lowNoiseMode — that's what the mode is for.

  // The highest milestone the user is at or past.
  const target = MILESTONES.filter((m) => user.streakCurrent >= m).pop();
  if (!target || user.milestonesCelebrated.includes(target)) {
    return { eligible: false, reason: 'no unreached milestone' };
  }

  // Only send at the user's checkInTime — avoids waking them up at 3am.
  if (!isCheckInHour(user, now)) {
    return { eligible: false, reason: 'outside checkInTime window' };
  }

  return {
    eligible: true,
    notification: streakMilestoneCopy(target),
  };
}
