/** Works out what to save when the repo picker closes. */
import type { GitHubRepo } from './github-api';

export interface TrackingChanges {
  track: GitHubRepo[];
  /** GitHub repo IDs. */
  untrack: number[];
}

/** A copy of `ids` with `id` flipped in or out. */
export function toggled(ids: ReadonlySet<number>, id: number): Set<number> {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}

/** Split the repos the user flipped into ones to track and ones to untrack. */
export function trackingChanges(
  repos: GitHubRepo[],
  trackedIds: ReadonlySet<number>,
  flippedIds: ReadonlySet<number>,
): TrackingChanges {
  const flipped = repos.filter((r) => flippedIds.has(r.id));
  return {
    track: flipped.filter((r) => !trackedIds.has(r.id)),
    untrack: flipped.filter((r) => trackedIds.has(r.id)).map((r) => r.id),
  };
}
