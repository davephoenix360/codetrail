/**
 * Brings the streak the app last saved up to date with GitHub.
 *
 * The app only recomputes the streak while it's open. Without this step
 * we'd tell someone who shipped but didn't open the app that their streak
 * was gone.
 */

import type { NotificationSettings } from './types';
import { daysBetween, localDateString } from './time';

/** Keep in step with STREAK_GRACE_DAYS in the app's src/lib/streak.ts. */
const STREAK_GRACE_DAYS = 2;
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_LOOKBACK_DAYS = 30;
const MAX_SEARCH_PAGES = 5;

/**
 * ISO dates of the user's commits to tracked repos since their last known
 * ship day. One commit search covers every repo, which matters because
 * Workers limit the number of requests per run.
 */
export async function fetchShipDates(
  user: NotificationSettings,
  trackedRepoIds: Set<number>,
  now: Date,
): Promise<string[]> {
  if (trackedRepoIds.size === 0) return [];
  if (!user.login || !user.githubAccessToken) throw new Error('no GitHub credentials');

  const since =
    user.lastShipDate ??
    new Date(now.getTime() - FIRST_LOOKBACK_DAYS * DAY_MS).toISOString().slice(0, 10);
  const query = encodeURIComponent(`author:${user.login} author-date:>=${since}`);

  const dates: string[] = [];
  for (let page = 1; page <= MAX_SEARCH_PAGES; page++) {
    const res = await fetch(
      `https://api.github.com/search/commits?q=${query}&sort=author-date&order=desc&per_page=100&page=${page}`,
      {
        headers: {
          Authorization: `Bearer ${user.githubAccessToken}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'CodeTrail-Notifications',
        },
      },
    );
    if (!res.ok) throw new Error(`GitHub commit search failed: ${res.status}`);

    const { items } = (await res.json()) as {
      items: Array<{ commit: { author: { date: string } }; repository: { id: number } }>;
    };
    for (const item of items) {
      if (trackedRepoIds.has(item.repository.id)) dates.push(item.commit.author.date);
    }
    if (items.length < 100) break;
  }
  return dates;
}

/** Apply newer ships to the saved streak, then check whether it's still alive. */
export function updateStreak(
  user: NotificationSettings,
  shipDates: string[],
  now: Date,
): NotificationSettings {
  const today = localDateString(now, user.timezone);
  let streak = user.streakCurrent;
  let last = user.lastShipDate;

  const days = new Set(shipDates.map((d) => localDateString(new Date(d), user.timezone)));
  for (const day of [...days].sort()) {
    if (day > today || (last !== null && day <= last)) continue;
    const continues = last !== null && dayGap(last, day) <= STREAK_GRACE_DAYS;
    streak = continues ? streak + 1 : 1;
    last = day;
  }

  const alive = last !== null && daysBetween(last, now, user.timezone) <= STREAK_GRACE_DAYS;
  return {
    ...user,
    lastShipDate: last,
    streakCurrent: alive ? streak : 0,
    brokenStreakLength: alive ? 0 : streak,
  };
}

/** Used when GitHub can't confirm the streak: say nothing about it. */
export function withoutStreak(user: NotificationSettings): NotificationSettings {
  return { ...user, streakCurrent: 0, brokenStreakLength: 0 };
}

function dayGap(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}
