import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { TrackedRepo } from './firebase-repos';
import { loadStreak, shouldPersistStreak, type StreakResult } from './streak';

const NOW = new Date('2026-06-15T18:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;

function repo(fullName: string): TrackedRepo {
  return {
    repoId: 1,
    repoFullName: fullName,
    name: fullName,
    stars: 0,
    updatedAt: '',
    trackedAt: 0,
    lastFetchedAt: 0,
  };
}

/** Inclusive range of "days ago" values. */
function daysAgo(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** Stand in for the OAuth Worker: one commit per listed day, honouring `since`. */
function stubCommits(byRepo: Record<string, number[] | 'fail'>) {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { owner: string; repo: string; since: string };
    const days = byRepo[`${body.owner}/${body.repo}`];
    if (days === 'fail' || !days) {
      return Response.json({ error: 'GitHub token expired' }, { status: 500 });
    }
    const commits = days
      .map((n) => ({ sha: String(n), date: new Date(NOW.getTime() - n * DAY_MS).toISOString() }))
      .filter((c) => c.date > body.since);
    return Response.json(commits);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const load = (...repos: string[]) =>
  loadStreak('token', 'me', repos.map(repo), { timeZone: 'UTC' });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('loadStreak grace period', () => {
  test('shipping after one missed day extends the streak', async () => {
    stubCommits({ 'a/b': [0, ...daysAgo(2, 11)] });
    expect((await load('a/b')).streak).toBe(11);
  });

  test('a missed day in the middle is bridged but not counted', async () => {
    stubCommits({ 'a/b': [0, 1, 3, 4] });
    expect((await load('a/b')).streak).toBe(4);
  });

  test('two missed days in a row end the streak', async () => {
    stubCommits({ 'a/b': [0, 1, 4, 5, 6] });
    expect((await load('a/b')).streak).toBe(2);
  });

  test('the streak is 0 once the last ship is three days old', async () => {
    stubCommits({ 'a/b': daysAgo(3, 12) });
    expect((await load('a/b')).streak).toBe(0);
  });
});

describe('loadStreak history window', () => {
  test.each([90, 365])('counts a %i-day streak in full', async (length) => {
    stubCommits({ 'a/b': daysAgo(0, length - 1) });
    expect((await load('a/b')).streak).toBe(length);
  });

  test('fetches each repo once when the streak is short', async () => {
    const fetchMock = stubCommits({ 'a/b': [0, 1, 20] });
    await load('a/b');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('totalCommits covers only the last 7 days, as the dashboard labels it', async () => {
    stubCommits({ 'a/b': daysAgo(0, 19) });
    expect((await load('a/b')).totalCommits).toBe(7);
  });
});

describe('loadStreak failures', () => {
  test('rejects with the underlying message when every repo fails', async () => {
    stubCommits({ 'a/b': 'fail', 'a/c': 'fail' });
    await expect(load('a/b', 'a/c')).rejects.toThrow('GitHub token expired');
  });

  test('still computes from the repos that loaded', async () => {
    stubCommits({ 'a/b': 'fail', 'a/c': [0, 1] });
    const result = await load('a/b', 'a/c');
    expect(result.streak).toBe(2);
    expect(result.reposFailed).toEqual(['a/b']);
  });
});

describe('shouldPersistStreak', () => {
  const result = (streak: number, reposFailed: string[]) =>
    ({ streak, reposFailed }) as StreakResult;

  test('a partial load does not overwrite a longer saved streak', () => {
    expect(shouldPersistStreak(result(1, ['a/b']), 10)).toBe(false);
  });
  test('a partial load that does not lower the streak is saved', () => {
    expect(shouldPersistStreak(result(11, ['a/b']), 10)).toBe(true);
  });
  test('a complete load is saved even when the streak drops', () => {
    expect(shouldPersistStreak(result(0, []), 10)).toBe(true);
  });
});
