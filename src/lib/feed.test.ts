import { describe, expect, test } from 'vitest';

import { feedProblem, formatFeedLine, isFeedFresh } from './feed';
import type { FeedEntry, FeedResponse } from './github-api';

const entry = (commitCount: number, totalCommits = commitCount): FeedEntry => ({
  friend: { githubId: 1, login: 'ada', avatarUrl: '', isOnCodeTrail: true, friendUid: 'u' },
  repo: { fullName: 'ada/app', commitCount, totalCommits, latestSha: 's', latestMessage: 'm' },
  date: '2026-06-15',
});

test('feed lines count each commit once', () => {
  expect(formatFeedLine(entry(1))).toBe('shipped 1 commit to ada/app');
  expect(formatFeedLine(entry(3))).toBe('shipped 3 commits to ada/app');
  expect(formatFeedLine(entry(3, 5))).toBe('shipped 3 commits to ada/app, +2 more in other repos');
});

describe('isFeedFresh', () => {
  const now = new Date('2026-06-15T12:00:00Z');
  const cached = { fetchedAt: '2026-06-15T11:30:00Z', friendIds: [1, 2] };

  test('a recent feed covering every friend needs no refetch', () => {
    expect(isFeedFresh(cached, [2, 1], now)).toBe(true);
    expect(isFeedFresh(cached, [1], now)).toBe(true);
  });

  test('an old feed, a new friend, or a cache from an older version does', () => {
    expect(isFeedFresh({ ...cached, fetchedAt: '2026-06-15T10:59:00Z' }, [1], now)).toBe(false);
    expect(isFeedFresh(cached, [1, 3], now)).toBe(false);
    expect(isFeedFresh({ fetchedAt: cached.fetchedAt }, [1], now)).toBe(false);
  });
});

test('a feed where every friend failed is a problem, not a quiet week', () => {
  const response = (failedFriends: number[], rateLimited = false): FeedResponse => ({
    fetchedAt: '',
    entries: [],
    failedFriends,
    rateLimited,
  });
  expect(feedProblem(response([]), 2)).toBeNull();
  expect(feedProblem(response([1]), 2)).toBeNull();
  expect(feedProblem(response([1, 2]), 2)).toMatch(/GitHub/);
  expect(feedProblem(response([1, 2], true), 2)).toMatch(/limit/);
});
