/**
 * The signed-in user and their profile, shared by every screen.
 *
 * `AuthProvider` sits at the root and owns the only auth and profile
 * listeners. Screens read from it with `useAuth()`, so opening one costs no
 * extra reads or writes and it has the profile straight away.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { onAuthStateChanged, signOut as fbSignOut, type User } from 'firebase/auth';

import type { StreakSnapshot, UserProfile } from '@/lib/account-types';
import { publishToIndex } from '@/lib/codetrail-index';
import { auth } from '@/lib/firebase';
import {
  clearPushToken,
  saveStreak,
  touchLastSeen as saveLastSeen,
  watchProfile,
} from '@/lib/user-profile';

/** If auth hasn't resolved by then, treat the user as signed out. */
const LOADING_TIMEOUT_MS = 10_000;
/** Offline writes never settle, so don't let one block signing out. */
const SIGN_OUT_WAIT_MS = 3_000;

type AuthState = ReturnType<typeof useAuthState>;

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  return <AuthContext.Provider value={useAuthState()}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const state = useContext(AuthContext);
  if (!state) throw new Error('useAuth must be used inside AuthProvider');
  return state;
}

function useAuthState() {
  const [user, setUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);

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

  // The writes below are best-effort: a failed one is retried by the next
  // visit, so it isn't worth interrupting the user.
  const touchLastSeen = useCallback(async () => {
    if (user) await saveLastSeen(user.uid).catch(warn('touchLastSeen'));
  }, [user]);

  const updateStreak = useCallback(
    async (snapshot: StreakSnapshot) => {
      if (user) await saveStreak(user.uid, snapshot).catch(warn('updateStreak'));
    },
    [user],
  );

  const signOut = useCallback(async () => {
    if (user) {
      // Otherwise this device would keep getting their notifications.
      await Promise.race([
        clearPushToken(user.uid).catch(warn('clearPushToken')),
        new Promise((resolve) => setTimeout(resolve, SIGN_OUT_WAIT_MS)),
      ]);
    }
    await fbSignOut(auth);
  }, [user]);

  return {
    user,
    /** True until we know whether someone is signed in. */
    loading,
    isSignedIn: !!user,
    /** Null until loaded, or while sign-in is still saving it. */
    userProfile,
    githubAccessToken: userProfile?.githubAccessToken ?? null,
    touchLastSeen,
    updateStreak,
    signOut,
  };
}

function warn(action: string) {
  return (e: unknown) => {
    if (__DEV__) console.warn(`[useAuth] ${action} failed:`, e);
  };
}
