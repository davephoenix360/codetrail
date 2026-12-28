/** Live access to the signed-in user's profile document. */
import { doc, onSnapshot } from 'firebase/firestore';

import type { UserProfile } from './account-types';
import { db } from './firebase';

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
