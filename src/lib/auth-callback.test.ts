import { beforeEach, expect, test, vi } from 'vitest';

import { processAuthCallback } from './auth-callback';

const fake = vi.hoisted(() => ({
  state: 'st' as string | null,
  profile: undefined as Record<string, unknown> | undefined,
  readFails: false,
  written: [] as Record<string, unknown>[],
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async () => fake.state,
    removeItem: async () => {
      fake.state = null;
    },
  },
}));
vi.mock('./firebase', () => ({ auth: { currentUser: { uid: 'u1' } }, db: {} }));
vi.mock('./codetrail-index', () => ({ publishToIndex: async () => {} }));
vi.mock('firebase/auth', () => ({
  GithubAuthProvider: { credential: () => ({}) },
  signInWithCredential: async () => {},
}));
vi.mock('firebase/firestore', () => ({
  doc: () => ({}),
  serverTimestamp: () => 'now',
  getDoc: async () => {
    if (fake.readFails) throw new Error('offline');
    return { exists: () => fake.profile !== undefined, data: () => fake.profile };
  },
  setDoc: async (_ref: unknown, data: Record<string, unknown>) => {
    fake.written.push(data);
  },
}));

const url = (code: string, rest = '&state=st') => `codetrail://auth/callback?code=${code}${rest}`;

beforeEach(() => {
  Object.assign(fake, { state: 'st', profile: undefined, readFails: false, written: [] });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: string) =>
    Response.json(
      input.endsWith('/user') ? { id: 7, login: 'ada', avatarUrl: 'a' } : { accessToken: 'tok' },
    ),
  );
});

test('a new user gets the starting profile', async () => {
  expect((await processAuthCallback(url('a'))).kind).toBe('newUser');
  expect(fake.written[0]).toMatchObject({ githubAccessToken: 'tok', streak: 0, createdAt: 'now' });
});

test('push registration writing the document first does not make a new user look old', async () => {
  fake.profile = { expoPushToken: 'x' };
  expect((await processAuthCallback(url('b'))).kind).toBe('newUser');
});

test('the same sign-in arriving twice with a differently written URL runs once', async () => {
  const [first, second] = await Promise.all([
    processAuthCallback(url('c')),
    processAuthCallback('codetrail://auth/callback?state=st&code=c'),
  ]);
  expect(first.kind).toBe('newUser');
  expect(second.kind).not.toBe('error');
  expect(fake.written).toHaveLength(1);
});

test('failing to read the profile is reported, not thrown', async () => {
  fake.readFails = true;
  expect((await processAuthCallback(url('d'))).kind).toBe('error');
});
