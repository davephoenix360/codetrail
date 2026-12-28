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

const post = (path: string, body: object) =>
  worker.fetch(
    new Request(`https://worker.test${path}`, {
      method: 'POST',
      body: JSON.stringify({ accessToken: 't', ...body }),
    }),
    env,
  );

test('/user/lookup answers 404 for an unknown GitHub user', async () => {
  vi.stubGlobal('fetch', async () => Response.json({}, { status: 404 }));
  expect((await post('/user/lookup', { login: 'nobody' })).status).toBe(404);
});

test('/repos/commits treats a deleted or private repo (404) as no commits', async () => {
  vi.stubGlobal('fetch', async () => Response.json({}, { status: 404 }));
  const response = await requestCommits();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([]);
});

test('/friends/feed puts each commit on the day it was made', async () => {
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString();
  const commit = (sha: string, date: string) => ({ sha, commit: { message: sha, author: { date } } });
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/users/ada/repos')) {
      return Response.json(
        ['ada/app', 'ada/lib'].map((full_name) => ({ full_name, pushed_at: day(0), private: false })),
      );
    }
    return Response.json(
      url.includes('/ada/app/')
        ? [commit('a3', day(0)), commit('a2', day(2)), commit('a1', day(2))]
        : [commit('l1', day(2))],
    );
  });

  const response = await post('/friends/feed', { friends: [{ githubId: 1, login: 'ada' }] });
  const { entries } = (await response.json()) as { entries: { date: string; repo: object }[] };
  expect(entries).toHaveLength(2);
  expect(entries[0]).toMatchObject({
    date: day(0).slice(0, 10),
    repo: { fullName: 'ada/app', commitCount: 1, totalCommits: 1, latestSha: 'a3' },
  });
  expect(entries[1]).toMatchObject({
    date: day(2).slice(0, 10),
    repo: { fullName: 'ada/app', commitCount: 2, totalCommits: 3, latestSha: 'a2' },
  });
});

test('/callback tells the app when the user declines on GitHub', async () => {
  const response = await worker.fetch(
    new Request('https://worker.test/callback?error=access_denied&error_description=No&state=s'),
    env,
  );
  expect(response.status).toBe(302);
  expect(response.headers.get('Location')).toBe(
    'codetrail://auth/callback?error=access_denied&error_description=No&state=s',
  );
});
