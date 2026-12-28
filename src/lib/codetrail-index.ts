/**
 * The index that answers "is this GitHub user on CodeTrail?".
 *
 * Keyed by numeric GitHub ID, not login: the ID is part of the Firebase
 * sign-in token, so firestore.rules can prove an entry belongs to whoever
 * writes it. A login isn't in the token, so an index keyed by login could
 * be claimed by anyone.
 */
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';

import { db } from './firebase';

const INDEX = 'usersByGithubId';

/** Add or refresh the signed-in user's own entry. */
export async function publishToIndex(user: {
  uid: string;
  githubId: number;
  login: string;
  avatarUrl: string;
}): Promise<void> {
  await setDoc(doc(db, INDEX, String(user.githubId)), {
    uid: user.uid,
    githubId: user.githubId,
    login: user.login,
    avatarUrl: user.avatarUrl,
    updatedAt: serverTimestamp(),
  });
}

/** The CodeTrail uid for a GitHub user, or null if they haven't signed up. */
export async function findCodeTrailUid(githubId: number): Promise<string | null> {
  const snap = await getDoc(doc(db, INDEX, String(githubId)));
  return snap.exists() ? ((snap.data() as { uid?: string }).uid ?? null) : null;
}
