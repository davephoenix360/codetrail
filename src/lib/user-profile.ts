/** All reads and writes of the signed-in user's own profile document. */
import { doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';

import type { StreakSnapshot, UserProfile } from './account-types';
import { db } from './firebase';

/** Merge `fields` into the profile, leaving everything else as it was. */
function updateProfile(uid: string, fields: Record<string, unknown>): Promise<void> {
  return setDoc(doc(db, 'users', uid), fields, { merge: true });
}

/**
 * Calls `onProfile` with the profile now and after every change.
 *
 * Listening, rather than reading once, matters at sign-in (screens mount
 * before the profile is written) and after connection drops: a one-off read
 * that missed left the app without a GitHub token until restarted.
 *
 * A document without a token isn't a usable profile yet, so it's skipped.
 */
export function watchProfile(
  uid: string,
  onProfile: (profile: UserProfile) => void,
  onError: (error: Error) => void,
): () => void {
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => {
      const profile = snap.data() as UserProfile | undefined;
      if (profile?.githubAccessToken) onProfile(profile);
    },
    onError,
  );
}

/** Record that the user has the app open. */
export function touchLastSeen(uid: string): Promise<void> {
  return updateProfile(uid, { lastSeenAt: serverTimestamp() });
}

/** Cache a streak result, for the next launch and the notification Worker. */
export function saveStreak(uid: string, snapshot: StreakSnapshot): Promise<void> {
  return updateProfile(uid, {
    streak: snapshot.streak,
    lastShippedAt: snapshot.lastShippedAt ? new Date(snapshot.lastShippedAt).getTime() : null,
    streakData: snapshot,
    streakUpdatedAt: Date.now(),
  });
}

/** Save where, and in which timezone, the notification Worker reaches the user. */
export function savePushRegistration(uid: string, token: string, timezone: string): Promise<void> {
  return updateProfile(uid, {
    expoPushToken: token,
    timezone,
    pushRegisteredAt: serverTimestamp(),
  });
}

/** Stop pushes to this device, e.g. before someone else signs in on it. */
export function clearPushToken(uid: string): Promise<void> {
  return updateProfile(uid, { expoPushToken: null });
}
