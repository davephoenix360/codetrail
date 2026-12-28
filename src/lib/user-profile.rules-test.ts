/** Runs the app's own profile listener against the Firestore emulator. */
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

import { clearPushToken, savePushRegistration, watchProfile } from './user-profile';

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('./firebase', () => ({
  get db() {
    return current.db;
  },
}));

let env: RulesTestEnvironment;
beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-codetrail-profile',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
  current.db = env.authenticatedContext('alice').firestore();
});
afterAll(() => env.cleanup());

test('delivers a profile that sign-in writes after we start watching', async () => {
  const onProfile = vi.fn();
  const stop = watchProfile('alice', onProfile, vi.fn());
  const ref = doc(current.db as Firestore, 'users', 'alice');

  // Push registration can write first; that isn't a usable profile yet.
  await setDoc(ref, { expoPushToken: 'x' }, { merge: true });
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(onProfile).not.toHaveBeenCalled();

  await setDoc(ref, { login: 'alice', githubAccessToken: 't' }, { merge: true });
  await vi.waitFor(() =>
    expect(onProfile).toHaveBeenLastCalledWith(expect.objectContaining({ login: 'alice' })),
  );
  stop();
});

test("reports an error when the profile can't be read", async () => {
  const onError = vi.fn();
  const stop = watchProfile('someone-else', vi.fn(), onError);
  await vi.waitFor(() => expect(onError).toHaveBeenCalled());
  stop();
});

test('signing out stops pushes without touching the rest of the profile', async () => {
  await savePushRegistration('alice', 'token', 'UTC');
  await clearPushToken('alice');
  const saved = await getDoc(doc(current.db as Firestore, 'users', 'alice'));
  expect(saved.data()).toMatchObject({ expoPushToken: null, timezone: 'UTC', login: 'alice' });
});
