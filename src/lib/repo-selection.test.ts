import { expect, test } from 'vitest';

import type { GitHubRepo } from './github-api';
import { toggled, trackingChanges } from './repo-selection';

const repo = (id: number) => ({ id, fullName: `me/${id}` }) as GitHubRepo;

test('flipped repos are split into ones to track and ones to untrack', () => {
  const changes = trackingChanges([repo(1), repo(2), repo(3)], new Set([1, 2]), new Set([2, 3]));
  expect(changes).toEqual({ track: [repo(3)], untrack: [2] });
});

test('tapping a repo twice leaves nothing to save', () => {
  const flipped = toggled(toggled(new Set(), 3), 3);
  expect(trackingChanges([repo(3)], new Set(), flipped)).toEqual({ track: [], untrack: [] });
});

test('tracked repos missing from the picker are left alone', () => {
  const changes = trackingChanges([repo(1)], new Set([1, 99]), new Set([1]));
  expect(changes).toEqual({ track: [], untrack: [1] });
});
