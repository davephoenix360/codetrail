/** Runs the app's own save code against firestore.rules in the emulator. */
import { readFileSync } from 'node:fs';
import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { disableNetwork, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

import { listFriends } from './firebase-friends';
import { listTrackedRepos, saveTrackingChanges } from './firebase-repos';
import type { GitHubRepo } from './github-api';

const current = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('./firebase', () => ({
  get db() {
    return current.db;
  },
}));

const repo = (id: number): GitHubRepo => ({
  id,
  name: `r${id}`,
  fullName: `me/r${id}`,
  description: null,
  language: null,
  stars: 0,
  updatedAt: '2026-01-01T00:00:00Z',
  isPrivate: false,
});

let env: RulesTestEnvironment;
beforeAll(async () => {
  env = await initializeTestEnvironment({
    // Its own project, so parallel test files don't clear each other's data.
    projectId: 'demo-codetrail-repos',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
  current.db = env.authenticatedContext('alice').firestore();
});
afterAll(() => env.cleanup());

const trackedIds = async () => (await listTrackedRepos('alice')).map((r) => r.repoId).sort();

test('saves additions and removals together', async () => {
  await saveTrackingChanges('alice', { track: [repo(1), repo(2)], untrack: [] });
  await saveTrackingChanges('alice', { track: [repo(3)], untrack: [1] });
  expect(await trackedIds()).toEqual([2, 3]);
});

test("cannot change another user's tracked repos", async () => {
  await assertFails(saveTrackingChanges('bob', { track: [repo(1)], untrack: [] }));
});

test('being offline is an error, not an empty list', async () => {
  const online = current.db;
  current.db = env.authenticatedContext('alice').firestore();
  await disableNetwork(current.db as Firestore);
  await expect(listTrackedRepos('alice')).rejects.toThrow();
  await expect(listFriends('alice')).rejects.toThrow();
  current.db = online;
});
