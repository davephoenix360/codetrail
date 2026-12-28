/** The last friends' feed we fetched, kept on the device per user. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { FeedResponse } from './github-api';

const STORAGE_PREFIX = '@codetrail:feed:';

export interface CachedFeed {
  fetchedAt: string; // ISO
  /** Friends the feed covers. Missing in caches from older app versions. */
  friendIds?: number[];
  response: FeedResponse;
}

export async function getCachedFeed(uid: string): Promise<CachedFeed | null> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_PREFIX + uid);
    return raw ? (JSON.parse(raw) as CachedFeed) : null;
  } catch (e) {
    if (__DEV__) console.warn('[feed-cache] getCachedFeed failed:', e);
    return null;
  }
}

export async function setCachedFeed(
  uid: string,
  response: FeedResponse,
  friendIds: number[],
): Promise<void> {
  try {
    const value: CachedFeed = { fetchedAt: response.fetchedAt, friendIds, response };
    await AsyncStorage.setItem(STORAGE_PREFIX + uid, JSON.stringify(value));
  } catch (e) {
    if (__DEV__) console.warn('[feed-cache] setCachedFeed failed:', e);
  }
}
