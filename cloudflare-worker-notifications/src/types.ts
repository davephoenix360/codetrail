/**
 * Shared types for the notifications scheduler.
 *
 * Mirrors src/lib/notification-prefs.ts + src/lib/account-types.ts on the
 * client side. Both files describe the SAME parent `users/{uid}` doc —
 * the Worker reads/writes that one doc, no sub-collection.
 *
 * See src/firestore.ts for the field mapping.
 */

export interface NotificationPrefs {
  dailyCheckIn: boolean;
  streakMilestones: boolean;
  streakBroken: boolean;
  welcomeBack: boolean;
  /** Deferred to v1.1 — kept here for forward compat. */
  friendActivity: boolean;
  /** Pauses everything except milestones, as the app's Settings screen says. */
  lowNoiseMode: boolean;
}

export interface NotificationSettings {
  prefs: NotificationPrefs;
  /** "HH:MM" 24h, default "20:00". */
  checkInTime: string;
  /** IANA timezone, e.g. "America/Edmonton". */
  timezone: string;
  /** Expo push token; null if registration failed or user denied. */
  expoPushToken: string | null;
  lastSentAt: {
    dailyCheckIn?: number;
    broken?: number;
    milestone?: number;
    welcomeBack?: number;
  };
  /** Streak milestone values that have already been celebrated. */
  milestonesCelebrated: number[];
  /** ms epoch — last time the app was foregrounded. */
  lastSeenAt: number;
  /** "YYYY-MM-DD" user-local — last day a tracked repo had a commit. */
  lastShipDate: string | null;
  /** Current streak. As saved by the app until streak.ts brings it up to date. */
  streakCurrent: number;
  /** Length of the streak that just ended; 0 if it's alive or already reset. */
  brokenStreakLength: number;
  /** For checking recent commits on GitHub. Never log the token. */
  login: string | null;
  githubAccessToken: string | null;
}

/** A rendered notification ready to send. */
export interface RenderedNotification {
  type: 'dailyCheckIn' | 'broken' | 'milestone' | 'welcomeBack';
  title: string;
  body: string;
  /** Custom key for analytics + deep link routing. */
  data: Record<string, string>;
}

/** Result of evaluating one notification type for one user. */
export interface EligibilityResult {
  eligible: boolean;
  reason?: string;
  notification?: RenderedNotification;
}

/** Service account JSON structure (from Firebase console → Project Settings → Service Accounts). */
export interface ServiceAccount {
  type: string;
  project_id: string;
  private_key_id: string;
  private_key: string;
  client_email: string;
  client_id: string;
  auth_uri: string;
  token_uri: string;
  auth_provider_x509_cert_url: string;
  client_x509_cert_url: string;
}

export interface Env {
  /** Set via `wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON`. */
  FIREBASE_SERVICE_ACCOUNT_JSON: string;
  /** Set via `wrangler secret put EXPO_ACCESS_TOKEN` (optional). */
  EXPO_ACCESS_TOKEN?: string;
  /** Set via `wrangler secret put TEST_AUTH_TOKEN` — gates /test route. */
  TEST_AUTH_TOKEN?: string;
  /** Plain vars from wrangler.toml [vars]. */
  LOG_LEVEL: string;
  FIRESTORE_PROJECT_ID: string;
}
