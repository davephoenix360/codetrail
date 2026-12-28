import { beforeEach, expect, test, vi } from 'vitest';

import worker from './index';

const env = { GITHUB_OAUTH_CLIENT_ID: 'id', GITHUB_OAUTH_CLIENT_SECRET: 'secret' };

function requestCommits() {
  return worker.fetch(
    new Request('https://worker.test/repos/commits', {
      method: 'POST',
      body: JSON.stringify({
        accessToken: 't',
        owner: 'a',
        repo: 'b',
        author: 'me',
        since: '2026-01-01T00:00:00Z',
      }),
    }),
    env,
  );
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

test('/repos/commits returns commits beyond the first page of 100', async () => {
  const all = Array.from({ length: 250 }, (_, i) => ({
    sha: String(i),
    commit: { author: { date: '2026-02-01T00:00:00Z' }, committer: null },
  }));
  vi.stubGlobal('fetch', async (url: string) => {
    const page = Number(new URL(url).searchParams.get('page') ?? '1');
    return Response.json(all.slice((page - 1) * 100, page * 100));
  });

  const commits = (await (await requestCommits()).json()) as unknown[];
  expect(commits).toHaveLength(250);
});

test('/repos/commits treats an empty repository (409) as no commits', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({ message: 'Git Repository is empty.' }, { status: 409 }),
  );

  const response = await requestCommits();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([]);
});

test('/repos/commits still reports other GitHub errors', async () => {
  vi.stubGlobal('fetch', async () => Response.json({}, { status: 401 }));
  expect((await requestCommits()).status).toBe(500);
});

test('/user/repos includes when each repo was last pushed to', async () => {
  vi.stubGlobal('fetch', async () => Response.json([{ id: 1, pushed_at: '2026-01-02T00:00:00Z' }]));
  const response = await worker.fetch(
    new Request('https://worker.test/user/repos', {
      method: 'POST',
      body: JSON.stringify({ accessToken: 't' }),
    }),
    env,
  );
  expect(await response.json()).toMatchObject([{ id: 1, pushedAt: '2026-01-02T00:00:00Z' }]);
});
