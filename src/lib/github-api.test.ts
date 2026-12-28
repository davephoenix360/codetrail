import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { listMyRepos } from './github-api';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test('a request that never gets an answer fails instead of loading forever', async () => {
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
    }),
  );
  const outcome = Promise.race([
    listMyRepos('t').catch((e: Error) => e.message),
    new Promise((resolve) => setTimeout(() => resolve('still loading'), 60_000)),
  ]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await outcome).toMatch(/took too long/);
});
