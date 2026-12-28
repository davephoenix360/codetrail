/**
 * Auth state + user profile.
 *
 * Subscribes to Firebase Auth and loads the user's profile doc from
 * Firestore. Exposes a unified view of "the currently signed-in user
 * and their GitHub account, including the access token for API calls."
 *
 * Single-account MVP. Multi-account will come in v2.0 — at that point,
 * this hook will grow linkedAccounts / primaryAccount / activeAccount
 * and the access token will move to a per-account subcollection.
 *
 * Has a 10-second "fail-open" timeout: if Firebase or Firestore never
 * reports the initial state, we set `loading: false` and surface an
 * error so the user can at least see the sign-in screen instead of a
 * perpetual spinner.
 */
import { useCallback, useEffect, useState } from 'react';
import { User, onAuthStateChanged, signOut as fbSignOut } from 'firebase/auth';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';

import { auth, db } from '@/lib/firebase';
import { publishToIndex } from '@/lib/codetrail-index';
import { UserProfile, StreakSnapshot } from '@/lib/account-types';
import { watchProfile } from '@/lib/user-profile';

const LOADING_TIMEOUT_MS = 10_000;

export function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);

  // Subscribe to Firebase Auth state.
  useEffect(() => {
    if (__DEV__) {
      console.log('[useAuth] subscribing to Firebase auth state');
    }

    // 10s fail-open timer.
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (__DEV__) {
        console.warn(
          `[useAuth] auth state did not resolve in ${LOADING_TIMEOUT_MS}ms — forcing "signed out"`,
        );
      }
      setError(new Error(`Auth state timed out after ${LOADING_TIMEOUT_MS}ms`));
      setLoading(false);
      timer = null;
    }, LOADING_TIMEOUT_MS);

    const cancelTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const unsub = onAuthStateChanged(
      auth,
      (u) => {
        cancelTimer();
        if (__DEV__) {
          console.log(
            '[useAuth] state:',
            u ? `signed in (uid=${u.uid}, email=${u.email ?? 'n/a'})` : 'signed out',
          );
        }
        if (!u) {
          // Signed out — clear profile state.
          setUserProfile(null);
        }
        setUser(u);
        setLoading(false);
      },
      (err) => {
        cancelTimer();
        if (__DEV__) console.error('[useAuth] auth state error:', err);
        setError(err);
        setLoading(false);
      },
    );

    return () => {
      unsub();
      cancelTimer();
    };
  }, []);

  // Follow the user's profile doc for as long as they're signed in.
  useEffect(() => {
    if (!user) return;
    return watchProfile(user.uid, setUserProfile, (e) => {
      if (__DEV__) console.error('[useAuth] failed to load user profile:', e);
      setError(e);
    });
  }, [user]);

  // Keep the user's lookup-index entry present and current. Sign-in writes
  // it too, but users who signed in before the index existed need this.
  // Best-effort: a missing entry only means friends see "not on CodeTrail".
  //
  // Keyed on the published fields so other profile changes (streak data,
  // last seen, etc.) don't re-trigger the write.
  const { uid, githubId, login, avatarUrl } = userProfile ?? {};
  useEffect(() => {
    if (!uid || !githubId || !login || !avatarUrl) return;
    publishToIndex({ uid, githubId, login, avatarUrl }).catch((e: unknown) => {
      if (__DEV__) {
        console.warn('[useAuth] could not refresh the lookup index (non-fatal):', e);
      }
    });
  }, [uid, githubId, login, avatarUrl]);

  /**
   * Persist "last seen" timestamp. Called on app start and on significant
   * user actions. Best-effort — failures are silent.
   */
  const touchLastSeen = useCallback(async (): Promise<void> => {
    if (!user) return;
    try {
      await setDoc(
        doc(db, 'users', user.uid),
        { lastSeenAt: serverTimestamp() },
        { merge: true },
      );
    } catch {
      // Best-effort.
    }
  }, [user]);

  /**
   * Write a fresh streak snapshot back to the user profile. Called by
   * useStreak after a successful loadStreak() so the next /repos mount
   * can render the dashboard instantly from cache.
   *
   * Best-effort: a failed write doesn't surface to the user. The next
   * /repos visit will just re-compute.
   */
  const updateStreak = async (snapshot: StreakSnapshot): Promise<void> => {
    if (!user) return;
    try {
      await setDoc(
        doc(db, 'users', user.uid),
        {
          streak: snapshot.streak,
          lastShippedAt: snapshot.lastShippedAt
            ? new Date(snapshot.lastShippedAt).getTime()
            : null,
          streakData: snapshot,
          streakUpdatedAt: Date.now(),
        },
        { merge: true },
      );
    } catch (e) {
      if (__DEV__) {
        console.warn('[useAuth] updateStreak failed:', e);
      }
    }
  };

  return {
    // Core auth
    user,
    loading,
    error,
    isSignedIn: !!user,

    // Profile
    userProfile,

    // Token of the signed-in user's GitHub account (for GitHub API calls).
    // null until the profile is loaded, or if the user has no profile doc
    // (e.g., first sign-in that hasn't completed writing it).
    githubAccessToken: userProfile?.githubAccessToken ?? null,

    // Actions
    touchLastSeen,
    signOut: () => fbSignOut(auth),
    updateStreak,
  };
}
