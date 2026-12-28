/**
 * Runs the real cron handler against in-memory Firestore, GitHub and Expo.
 */
import { generateKeyPairSync } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';

import worker from './index';
import type { Env } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;
const CHECK_IN = new Date('2026-06-15T20:00:00Z');
const TOKEN = 'ExponentPushToken[abc]';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const env = {
  FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
    private_key: privateKey,
    private_key_id: 'k',
    client_email: 'svc@test',
  }),
  FIRESTORE_PROJECT_ID: 'p',
  LOG_LEVEL: 'info',
} as Env;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Fields = Record<string, any>;
const str = (v: string) => ({ stringValue: v });
const int = (v: number) => ({ integerValue: String(v) });
const bool = (v: boolean) => ({ booleanValue: v });
const map = (fields: Fields) => ({ mapValue: { fields } });

/** What the app stores for a ship day: UTC midnight of the user's local date. */
const shipped = (date: string) => int(Date.parse(`${date}T00:00:00Z`));

interface Commit {
  repoId: number;
  date: string;
}
let users: Record<string, Fields>;
let commits: Commit[];
let expoTicket: () => Response | object;
let githubStatus: number;
let pushes: { to: string; body: string; data: Record<string, string> }[];

function user(overrides: Fields = {}): Fields {
  return {
    login: str('me'),
    githubAccessToken: str('gh-token'),
    expoPushToken: str(TOKEN),
    timezone: str('UTC'),
    streak: int(5),
    lastShippedAt: shipped('2026-06-14'),
    lastSeenAt: { timestampValue: CHECK_IN.toISOString() },
    ...overrides,
  };
}

function matches(fields: Fields, filter: any): boolean {
  const value = filter.field.fieldPath
    .split('.')
    .reduce((f: any, key: string) => (f?.mapValue?.fields ?? f)?.[key], fields);
  if (filter.op === 'EQUAL') return JSON.stringify(value) === JSON.stringify(filter.value);
  if (filter.op === 'GREATER_THAN') return value?.stringValue > filter.value.stringValue;
  throw new Error(`unsupported op ${filter.op}`);
}

async function fakeFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  if (url.host === 'oauth2.googleapis.com') return Response.json({ access_token: 'fs' });

  if (url.host === 'exp.host') {
    const messages = JSON.parse(String(init?.body));
    const ticket = expoTicket();
    if (ticket instanceof Response) return ticket;
    pushes.push(...messages);
    return Response.json({ data: messages.map(() => ticket) });
  }

  if (url.host === 'api.github.com') {
    if (githubStatus !== 200) return Response.json({}, { status: githubStatus });
    const since = /author-date:>=(\S+)/.exec(url.searchParams.get('q') ?? '')![1]!;
    const items = commits
      .filter((c) => c.date >= since)
      .map((c) => ({ commit: { author: { date: c.date } }, repository: { id: c.repoId } }));
    const page = Number(url.searchParams.get('page') ?? '1');
    return Response.json({
      total_count: items.length,
      items: items.slice((page - 1) * 100, page * 100),
    });
  }

  if (url.pathname.endsWith(':runQuery')) {
    const { where } = JSON.parse(String(init?.body)).structuredQuery;
    const found = Object.entries(users).filter(([, f]) => matches(f, where.fieldFilter));
    return Response.json(
      found.length
        ? found.map(([uid, fields]) => ({ document: { name: `x/users/${uid}`, fields } }))
        : [{ readTime: 'now' }],
    );
  }

  const [, uid, sub] = /\/users\/([^/]+)(\/trackedRepos)?$/.exec(url.pathname)!;
  if (sub) return Response.json({ documents: [{ name: `x/users/${uid}/trackedRepos/1` }] });
  const doc = users[uid!]!;
  if (init?.method === 'PATCH') {
    const [root, leaf] = url.searchParams.get('updateMask.fieldPaths')!.split('.');
    const value = JSON.parse(String(init.body)).fields[root!];
    doc[root!] = leaf
      ? map({ ...doc[root!]?.mapValue.fields, ...value.mapValue.fields })
      : value;
  }
  return Response.json({ fields: doc });
}

async function runCron(at: Date = CHECK_IN) {
  vi.setSystemTime(at);
  pushes = [];
  await worker.scheduled({} as ScheduledController, env, {} as ExecutionContext);
  return pushes.map((p) => p.data.type);
}

beforeEach(() => {
  vi.useFakeTimers({ now: CHECK_IN, toFake: ['Date'] });
  vi.stubGlobal('fetch', fakeFetch);
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
  users = { u1: user() };
  commits = [];
  expoTicket = () => ({ status: 'ok' });
  githubStatus = 200;
});

// ---- Finding users and reading their settings ----

test('reaches a user who never opened notification settings', async () => {
  expect(await runCron()).toEqual(['dailyCheckIn']);
});

test('reaches a user who saved settings', async () => {
  users.u1 = user({
    notificationPrefs: map({ dailyCheckIn: bool(true), checkInTime: str('20:00') }),
  });
  expect(await runCron()).toEqual(['dailyCheckIn']);
});

test('respects a setting that is turned off', async () => {
  users.u1 = user({ notificationPrefs: map({ dailyCheckIn: bool(false) }) });
  expect(await runCron()).toEqual([]);
});

test('turning off daily check-ins leaves milestones on', async () => {
  users.u1 = user({ streak: int(7), notificationPrefs: map({ dailyCheckIn: bool(false) }) });
  expect(await runCron()).toEqual(['milestone']);
});

test('one unreadable user does not stop the others', async () => {
  users = { bad: user({ timezone: str('Not/AZone') }), u1: user() };
  expect(await runCron()).toEqual(['dailyCheckIn']);
});

// ---- Daily check-in ----

test('skips the daily check-in when the user already shipped today', async () => {
  commits = [{ repoId: 1, date: '2026-06-15T10:00:00Z' }];
  expect(await runCron()).toEqual([]);
});

test('ignores commits to repos the user does not track', async () => {
  commits = [{ repoId: 99, date: '2026-06-15T10:00:00Z' }];
  expect(await runCron()).toEqual(['dailyCheckIn']);
});

test('never mentions a 0-day streak in the daily check-in', async () => {
  users.u1 = user({ streak: int(0), lastShippedAt: { nullValue: null } });
  for (const roll of [0, 0.4, 0.9]) {
    vi.spyOn(Math, 'random').mockReturnValue(roll);
    delete users.u1!.lastSentAt;
    await runCron();
    expect(pushes[0]!.body).not.toMatch(/\b0\b/);
  }
});

// ---- Welcome back ----

test('does not welcome back someone who was just here', async () => {
  expect(await runCron(new Date('2026-06-15T12:00:00Z'))).toEqual([]);
});

test('does not welcome back someone with no recorded visit', async () => {
  delete users.u1!.lastSeenAt;
  expect(await runCron(new Date('2026-06-15T12:00:00Z'))).toEqual([]);
});

test('welcomes back a user who has been away for 7+ days, with the real day count', async () => {
  users.u1 = user({ lastSeenAt: { timestampValue: '2026-06-05T12:00:00Z' } });
  expect(await runCron(new Date('2026-06-15T12:00:00Z'))).toEqual(['welcomeBack']);
  expect(pushes[0]!.data.daysSince).toBe('10');
});

// ---- Streak broken ----

test('announces a broken streak once, with its length', async () => {
  users.u1 = user({ streak: int(5), lastShippedAt: shipped('2026-06-12') });
  expect(await runCron()).toEqual(['broken']);
  expect(pushes[0]!.data.brokenLength).toBe('5');
  expect(await runCron(new Date(CHECK_IN.getTime() + DAY_MS))).toEqual(['dailyCheckIn']);
});

test('stays quiet about the streak while it is inside the grace period', async () => {
  users.u1 = user({ lastShippedAt: shipped('2026-06-13') });
  expect(await runCron()).toEqual(['dailyCheckIn']);
});

test('reads the ship day correctly west of UTC', async () => {
  // 20:00 on 14 June in Edmonton; last ship on 12 June is still in grace.
  users.u1 = user({ timezone: str('America/Edmonton'), lastShippedAt: shipped('2026-06-12') });
  expect(await runCron(new Date('2026-06-15T02:00:00Z'))).toEqual(['dailyCheckIn']);
});

test('does not call a streak broken when the user shipped without opening the app', async () => {
  users.u1 = user({ streak: int(5), lastShippedAt: shipped('2026-06-10') });
  commits = ['11', '12', '14'].map((d) => ({ repoId: 1, date: `2026-06-${d}T10:00:00Z` }));
  expect(await runCron()).toEqual(['milestone']);
});

test('makes no streak claims when GitHub cannot confirm them', async () => {
  users.u1 = user({ streak: int(7), lastShippedAt: shipped('2026-06-12') });
  githubStatus = 401;
  expect(await runCron()).toEqual(['dailyCheckIn']);
  expect(pushes[0]!.body).not.toMatch(/\d/);
});

// ---- Milestones ----

test('counts ships made since the app was last opened toward a milestone', async () => {
  users.u1 = user({ streak: int(5), lastShippedAt: shipped('2026-06-12') });
  commits = ['13', '15'].map((d) => ({ repoId: 1, date: `2026-06-${d}T10:00:00Z` }));
  expect(await runCron()).toEqual(['milestone']);
  expect(pushes[0]!.data.value).toBe('7');
});

test('celebrates only the highest milestone reached', async () => {
  users.u1 = user({ streak: int(35) });
  expect(await runCron()).toEqual(['milestone']);
  expect(pushes[0]!.data.value).toBe('30');
  expect(await runCron(new Date(CHECK_IN.getTime() + DAY_MS))).toEqual(['dailyCheckIn']);
});

// ---- Low-noise mode: milestones only, as Settings describes ----

test('low-noise mode lets milestones through', async () => {
  users.u1 = user({ streak: int(7), notificationPrefs: map({ lowNoiseMode: bool(true) }) });
  expect(await runCron()).toEqual(['milestone']);
});

test('low-noise mode pauses broken-streak and welcome-back messages', async () => {
  users.u1 = user({
    lastShippedAt: shipped('2026-06-12'),
    lastSeenAt: { timestampValue: '2026-06-01T12:00:00Z' },
    notificationPrefs: map({ lowNoiseMode: bool(true) }),
  });
  expect(await runCron()).toEqual([]);
});

// ---- Delivery ----

test('retries a milestone after Expo rejects it', async () => {
  users.u1 = user({ streak: int(7) });
  expoTicket = () => new Response('down', { status: 500 });
  await runCron();
  expect(users.u1!.lastSentAt).toBeUndefined();
  expect(users.u1!.milestonesCelebrated).toBeUndefined();

  expoTicket = () => ({ status: 'ok' });
  expect(await runCron()).toEqual(['milestone']);
});

test('does not mark a notification sent when its ticket is an error', async () => {
  expoTicket = () => ({ status: 'error', details: { error: 'InvalidCredentials' } });
  await runCron();
  expect(users.u1!.lastSentAt).toBeUndefined();
});

test('sends once per day', async () => {
  expect(await runCron()).toEqual(['dailyCheckIn']);
  expect(await runCron()).toEqual([]);
});

test('/test asks for a uid instead of guessing one', async () => {
  const response = await worker.fetch(
    new Request('https://worker.test/test', { headers: { Authorization: 'Bearer pw' } }),
    { ...env, TEST_AUTH_TOKEN: 'pw' } as Env,
  );
  expect(response.status).toBe(400);
});
