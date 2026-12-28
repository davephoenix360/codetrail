/**
 * useFeed — the friends' activity feed, cache first.
 *
 *  - Shows the cached entries immediately, if there are any.
 *  - Fetches only when the cache is over an hour old or doesn't cover every
 *    friend. Each fetch costs several GitHub calls per friend.
 *  - `refresh()` always fetches. If it fails, existing entries stay up.
 *
 * Only friends on CodeTrail are included.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { feedProblem, isFeedFresh } from '@/lib/feed';
import { getCachedFeed, setCachedFeed } from '@/lib/feed-cache';
import type { Friend } from '@/lib/firebase-friends';
import { getFriendFeed, type FeedEntry } from '@/lib/github-api';

interface UseFeedInput {
  uid: string | null;
  accessToken: string | null;
  friends: Friend[];
  /** False until `friends` has been read, so "none yet" isn't taken as "none". */
  friendsLoaded: boolean;
}

interface UseFeedResult {
  state: 'loading' | 'ready' | 'error';
  entries: FeedEntry[];
  error: string | null;
  /** True while a fetch is running. */
  refreshing: boolean;
  refresh: () => Promise<void>;
}

export function useFeed({
  uid,
  accessToken,
  friends,
  friendsLoaded,
}: UseFeedInput): UseFeedResult {
  const [entries, setEntries] = useState<FeedEntry[]>([]);
  const [state, setState] = useState<UseFeedResult['state']>('loading');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const friendsOnApp = useMemo(() => friends.filter((f) => f.isOnCodeTrail), [friends]);
  // `friends` is a new array after every reload; this only changes with its contents.
  const friendKey = friendsOnApp.map((f) => f.githubId).sort((a, b) => a - b).join(',');

  // Identifies the latest fetch, so a slow older one can't overwrite it.
  const fetchIdRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!uid || !accessToken || friendsOnApp.length === 0) return;
    const fetchId = ++fetchIdRef.current;
    setRefreshing(true);
    setError(null);
    setState((prev) => (prev === 'error' ? 'loading' : prev));
    try {
      const response = await getFriendFeed(accessToken, friendsOnApp, { days: 7, maxFriends: 25 });
      const problem = feedProblem(response, friendsOnApp.length);
      if (problem) throw new Error(problem);
      if (fetchId !== fetchIdRef.current) return;
      setEntries(response.entries);
      setState('ready');
      // Don't keep an incomplete feed for an hour; retry on the next visit.
      if (response.failedFriends.length === 0) {
        void setCachedFeed(uid, response, friendsOnApp.map((f) => f.githubId));
      }
    } catch (e) {
      if (fetchId !== fetchIdRef.current) return;
      if (__DEV__) console.warn('[useFeed] refresh failed:', e);
      setError(e instanceof Error ? e.message : 'Try again.');
      setState((prev) => (prev === 'ready' ? 'ready' : 'error'));
    } finally {
      if (fetchId === fetchIdRef.current) setRefreshing(false);
    }
  }, [uid, accessToken, friendsOnApp]);

  useEffect(() => {
    if (!uid || !accessToken || !friendsLoaded) return;
    let cancelled = false;
    void (async () => {
      const friendIds = friendKey ? friendKey.split(',').map(Number) : [];
      if (friendIds.length === 0) {
        fetchIdRef.current++; // Drop any fetch for friends since removed.
        setEntries([]);
        setError(null);
        setRefreshing(false);
        setState('ready');
        return;
      }
      const cached = await getCachedFeed(uid);
      if (cancelled) return;
      if (cached) {
        // Leave out friends removed since it was saved.
        const shown = cached.response.entries.filter((e) =>
          friendIds.includes(e.friend.githubId),
        );
        const fresh = isFeedFresh(cached, friendIds);
        setEntries(shown);
        if (fresh || shown.length > 0) setState('ready');
        if (fresh) return;
      }
      await refresh();
    })();
    return () => {
      cancelled = true;
    };
    // `refresh` changes whenever the friends list is re-read; `friendKey`
    // already covers the changes that need a new feed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, accessToken, friendsLoaded, friendKey]);

  return { state, entries, error, refreshing, refresh };
}
