/**
 * Runs the app's own index code against firestore.rules in the emulator.
 */
import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, setDoc, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';

import { findCodeTrailUid, publishToIndex } from './codetrail-index';

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('./firebase', () => ({
  get db() {
    return current.db;
  },
}));

const alice = { uid: 'alice-uid', githubId: 111, login: 'alice', avatarUrl: 'https://a/111' };
const mallory = { uid: 'mallory-uid', githubId: 666, login: 'mallory', avatarUrl: 'https://a/666' };

let env: RulesTestEnvironment;

/** Sign in the way Firebase does after GitHub login: the token carries the GitHub ID. */
function signedIn(user: typeof alice): Firestore {
  return env
    .authenticatedContext(user.uid, {
      firebase: {
        sign_in_provider: 'github.com',
        identities: { 'github.com': [String(user.githubId)] },
      },
    })
    .firestore() as unknown as Firestore;
}

function as(user: typeof alice) {
  current.db = signedIn(user);
}

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-codetrail',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
});
beforeEach(() => env.clearFirestore());
afterAll(() => env.cleanup());

test('a user can publish themselves and be found by others', async () => {
  as(alice);
  await assertSucceeds(publishToIndex(alice));
  as(mallory);
  expect(await findCodeTrailUid(alice.githubId)).toBe(alice.uid);
});

test('publishing again on a later visit works, even after a GitHub rename', async () => {
  as(alice);
  await publishToIndex(alice);
  await assertSucceeds(publishToIndex({ ...alice, login: 'alice-renamed' }));
});

test('someone who has not signed up is not found', async () => {
  as(alice);
  expect(await findCodeTrailUid(999)).toBeNull();
});

test("a user cannot take over someone else's entry", async () => {
  as(alice);
  await publishToIndex(alice);
  as(mallory);
  await assertFails(publishToIndex({ ...mallory, githubId: alice.githubId }));
  expect(await findCodeTrailUid(alice.githubId)).toBe(alice.uid);
});

test('a user cannot claim an entry before its owner signs up', async () => {
  as(mallory);
  await assertFails(publishToIndex({ ...mallory, githubId: alice.githubId }));
});

test("a user cannot point their own entry at someone else's uid", async () => {
  as(mallory);
  await assertFails(publishToIndex({ ...mallory, uid: alice.uid }));
});

test('a session without a GitHub identity cannot publish', async () => {
  current.db = env.authenticatedContext('anon-uid').firestore();
  await assertFails(publishToIndex({ ...alice, uid: 'anon-uid' }));
});

test('an entry cannot carry extra data', async () => {
  await assertFails(
    setDoc(doc(signedIn(alice), 'usersByGithubId', '111'), { ...alice, note: 'x' }),
  );
});

test('the index cannot be listed or read while signed out', async () => {
  await assertFails(getDocs(collection(signedIn(alice), 'usersByGithubId')));
  const signedOut = env.unauthenticatedContext().firestore() as unknown as Firestore;
  await assertFails(getDoc(doc(signedOut, 'usersByGithubId', '111')));
});

test('the old username index is closed', async () => {
  const entry = doc(signedIn(mallory), 'usersByLogin', 'alice');
  await assertFails(setDoc(entry, { uid: mallory.uid }));
  await assertFails(getDoc(entry));
});

test("a user cannot read another user's profile, which holds their GitHub token", async () => {
  await assertSucceeds(setDoc(doc(signedIn(alice), 'users', alice.uid), { githubAccessToken: 't' }));
  await assertFails(getDoc(doc(signedIn(mallory), 'users', alice.uid)));
});
