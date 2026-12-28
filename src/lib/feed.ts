/**
 * Feed formatting helpers.
 *
 * Pure functions that turn a FeedEntry into hype-man copy. No side
 * effects, no React — easy to test in isolation.
 *
 * Voice rules (from BRIEF.md):
 *  - No "you failed / missed / lost" language
 *  - No "they shipped 3x more" comparisons
 *  - No exclamation points (let the user's own data speak)
 *  - Aggregate progress is fine
 *  - Hype, never shame
 */
import type { FeedEntry, FeedResponse } from "./github-api";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const FRESH_FOR_MS = 60 * 60 * 1000;

/** What a friend did that day. Shown right after their @handle. */
export function formatFeedLine({ repo }: FeedEntry): string {
  const line = `shipped ${repo.commitCount} ${repo.commitCount === 1 ? "commit" : "commits"} to ${repo.fullName}`;
  const elsewhere = repo.totalCommits - repo.commitCount;
  return elsewhere > 0 ? `${line}, +${elsewhere} more in other repos` : line;
}

/** Whether a cached feed is recent enough and covers all of `friendIds`. */
export function isFeedFresh(
  cached: { fetchedAt: string; friendIds?: number[] },
  friendIds: number[],
  now: Date = new Date(),
): boolean {
  const covered = new Set(cached.friendIds);
  return (
    now.getTime() - Date.parse(cached.fetchedAt) < FRESH_FOR_MS &&
    friendIds.every((id) => covered.has(id))
  );
}

/**
 * Why a feed response can't be shown, or null if it can. The Worker skips
 * friends it couldn't load, so if it skipped everyone, an empty feed means
 * "GitHub didn't answer" and not "your friends were quiet".
 */
export function feedProblem(response: FeedResponse, friendCount: number): string | null {
  if (response.failedFriends.length < friendCount) return null;
  return response.rateLimited
    ? "You've hit GitHub's hourly limit. Try again a bit later."
    : "GitHub didn't answer. Try again in a moment.";
}

/**
 * "today" / "yesterday" / "3d ago" / "1w ago".
 *
 * `now` defaults to the current time; pass an explicit value in tests.
 * `entryDate` is the entry's date (YYYY-MM-DD, UTC). For "today" /
 * "yesterday" we compare the UTC day. For older we count days.
 */
export function timeAgo(entryDate: string, now: Date = new Date()): string {
  // entryDate is YYYY-MM-DD. Parse as UTC midnight.
  const entry = new Date(`${entryDate}T00:00:00Z`);
  if (Number.isNaN(entry.getTime())) return entryDate;

  // Same UTC day?
  const nowDay = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const entryDay = Date.UTC(
    entry.getUTCFullYear(),
    entry.getUTCMonth(),
    entry.getUTCDate(),
  );
  const daysAgo = Math.round((nowDay - entryDay) / MS_PER_DAY);

  if (daysAgo === 0) return "today";
  if (daysAgo === 1) return "yesterday";
  if (daysAgo < 7) return `${daysAgo}d ago`;
  if (daysAgo < 14) return "1w ago";
  if (daysAgo < 30) return `${Math.floor(daysAgo / 7)}w ago`;
  return `${Math.floor(daysAgo / 30)}mo ago`;
}
