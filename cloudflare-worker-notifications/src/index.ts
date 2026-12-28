/**
 * Cloudflare Worker entry — codetrail-notifications.
 *
 * Trigger: cron (hourly via wrangler.toml [triggers] crons).
 *
 * Flow per invocation:
 *   1. Mint Firestore access token (cached per isolate).
 *   2. List all users with a push token.
 *   3. For each user in their check-in hour, refresh the streak from GitHub.
 *      Then pick at most one eligible notification.
 *   4. Batch all eligible notifications and send via Expo Push.
 *   5. Mark each sent notification's lastSentAt in Firestore.
 *   6. Log results.
 */

import type { Env, NotificationSettings, RenderedNotification } from './types';
import {
  getFirestoreAccessToken,
  listAllUsersWithNotifications,
  getNotificationSettings,
  markNotificationSent,
  listTrackedRepoIds,
  recordMilestonesCelebrated,
} from './firestore';
import { sendNotifications, type SendItem } from './expo-push';
import { fetchShipDates, updateStreak, withoutStreak } from './streak';
import { isCheckInHour } from './time';
import { evaluateDailyCheckIn } from './notifications/daily-check-in';
import { evaluateStreakMilestone, MILESTONES } from './notifications/streak-milestone';
import { evaluateStreakBroken } from './notifications/streak-broken';
import { evaluateWelcomeBack } from './notifications/welcome-back';

/** The single most relevant notification for this user right now, if any. */
function pickNotification(
  user: NotificationSettings,
  now: Date,
): RenderedNotification | undefined {
  return [
    evaluateStreakMilestone(user, now),
    evaluateStreakBroken(user, now),
    evaluateWelcomeBack(user, now),
    evaluateDailyCheckIn(user, now),
  ].find((result) => result.eligible)?.notification;
}

/**
 * Bring the streak up to date from GitHub. Skipped outside the user's
 * check-in hour, when no streak-related notification can be sent.
 */
async function withCurrentStreak(
  env: Env,
  uid: string,
  settings: NotificationSettings,
  now: Date,
  accessToken: string,
): Promise<NotificationSettings> {
  if (!isCheckInHour(settings, now)) return settings;
  try {
    const repoIds = await listTrackedRepoIds(env.FIRESTORE_PROJECT_ID, uid, accessToken);
    return updateStreak(settings, await fetchShipDates(settings, repoIds, now), now);
  } catch (err) {
    console.warn(`notifications-scheduler: streak check failed for ${uid}`, String(err));
    return withoutStreak(settings);
  }
}

// Workers' default export — handles scheduled (cron) events AND HTTP requests.
export default {
  /**
   * HTTP fetch handler. Routes:
   *   GET /health → { ok: true, schedule: "0 * * * *" }
   *   GET /test?uid=<uid>   → fires a test push to the given uid (or default to "me")
   *                            Requires Authorization: Bearer <TEST_AUTH_TOKEN>.
   *   GET /test/me          → shortcut for /test?uid=AC2OdH3GOvbvd04nXHwI5Jpv13
   *                            (the signed-in user, hardcoded for convenience)
   *   *                     → 404
   *
   * The /test route does NOT call markNotificationSent — the real cron run
   * is unaffected. Title is prefixed "[Test]" so it's visibly not a real
   * eligibility-driven notification.
   */
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // CORS preflight: keep cheap and safe.
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204 });
    }

    if (url.pathname === '/health') {
      return Response.json({
        ok: true,
        schedule: '0 * * * *',
        service: 'codetrail-notifications',
        ts: new Date().toISOString(),
      });
    }

    if (url.pathname === '/test' || url.pathname === '/test/me') {
      // Auth — only callers with the secret can fire a test push.
      const auth = request.headers.get('Authorization') ?? '';
      const expected = `Bearer ${env.TEST_AUTH_TOKEN ?? ''}`;
      if (!env.TEST_AUTH_TOKEN || auth !== expected) {
        return Response.json(
          { ok: false, error: 'unauthorized' },
          { status: 401 },
        );
      }

      // Resolve target uid.
      let uid = url.searchParams.get('uid');
      if (url.pathname === '/test/me' || uid === 'me' || !uid) {
        uid = 'AC2OdH3GOvbvd04nXHwI5Jpv13'; // davephoenix360
      }

      try {
        const accessToken = await getFirestoreAccessToken(env.FIREBASE_SERVICE_ACCOUNT_JSON);
        const settings = await getNotificationSettings(env.FIRESTORE_PROJECT_ID, uid, accessToken);
        if (!settings) {
          return Response.json({ ok: false, error: `no settings for uid=${uid}` }, { status: 404 });
        }
        if (!settings.expoPushToken) {
          return Response.json(
            { ok: false, error: 'user has no expoPushToken — sign in to register one' },
            { status: 400 },
          );
        }

        // Build a clearly-marked test notification. Uses the same shape
        // as a real dailyCheckIn but with [Test] in the title so it
        // doesn't masquerade as a real one in analytics.
        const notification: RenderedNotification = {
          type: 'dailyCheckIn',
          title: '[Test] CodeTrail',
          body: `If you can see this, the push loop works end-to-end. (uid=${uid.slice(0, 6)}…)`,
          data: { uid, test: '1', streak: String(settings.streakCurrent ?? 0) },
        };

        const result = await sendNotifications(
          [{ uid, token: settings.expoPushToken, notification }],
          {
            projectId: env.FIRESTORE_PROJECT_ID,
            accessToken,
            tokenToUid: () => uid,
          },
        );

        return Response.json({
          ok: result.sent > 0,
          sent: result.sent,
          failed: result.failed,
          cleared: result.cleared,
          uid,
          tokenTail: settings.expoPushToken.slice(-12),
        });
      } catch (err) {
        console.error('/test: error', err);
        return Response.json(
          { ok: false, error: String(err) },
          { status: 500 },
        );
      }
    }

    return Response.json(
      { ok: false, error: 'not found — try /health or /test' },
      { status: 404 },
    );
  },

  /**
   * Cron trigger. Cloudflare passes a ScheduledController with
   * cron + scheduledTime. The handler should be idempotent (we run
   * hourly, so each run should make forward progress only).
   */
  async scheduled(
    _event: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const now = new Date();
    console.log(JSON.stringify({
      level: 'info',
      message: 'notifications-scheduler: tick',
      time: now.toISOString(),
    }));

    try {
      const accessToken = await getFirestoreAccessToken(env.FIREBASE_SERVICE_ACCOUNT_JSON);

      const users = await listAllUsersWithNotifications(
        env.FIRESTORE_PROJECT_ID,
        accessToken,
      );

      const sendQueue: SendItem[] = [];
      const tokenToUid = new Map<string, string>();

      for (const { uid, settings } of users) {
        if (!settings.expoPushToken) continue;
        try {
          const current = await withCurrentStreak(env, uid, settings, now, accessToken);
          const notification = pickNotification(current, now);
          if (notification) {
            sendQueue.push({ uid, token: settings.expoPushToken, notification });
            tokenToUid.set(settings.expoPushToken, uid);
          }
        } catch (err) {
          // One bad profile must not cost everyone else their notification.
          console.error(`notifications-scheduler: skipped ${uid}`, err);
        }
      }

      console.log(JSON.stringify({
        level: 'info',
        message: 'notifications-scheduler: evaluated',
        totalUsers: users.length,
        eligibleToSend: sendQueue.length,
      }));

      if (sendQueue.length === 0) return;

      const result = await sendNotifications(sendQueue, {
        projectId: env.FIRESTORE_PROJECT_ID,
        accessToken,
        tokenToUid: (token) => tokenToUid.get(token) ?? null,
      });

      // Mark each accepted notification's lastSentAt. We do this in a
      // best-effort loop — if one fails, the user might get a duplicate
      // next run (the eligibility check will catch it).
      for (const item of result.delivered) {
        try {
          await markNotificationSent(
            env.FIRESTORE_PROJECT_ID,
            item.uid,
            item.notification.type,
            accessToken,
          );
          if (item.notification.type === 'milestone') {
            // Extract the milestone value from the data payload.
            const value = Number(item.notification.data['value'] ?? '0');
            if (value > 0) {
              await recordMilestonesCelebrated(
                env.FIRESTORE_PROJECT_ID,
                item.uid,
                // Smaller ones count as celebrated too, or they'd follow
                // on the next days.
                MILESTONES.filter((m) => m <= value),
                accessToken,
              );
            }
          }
        } catch (err) {
          console.error(`markNotificationSent failed for ${item.uid}/${item.notification.type}:`, err);
        }
      }

      console.log(JSON.stringify({
        level: 'info',
        message: 'notifications-scheduler: complete',
        sent: result.sent,
        failed: result.failed,
        cleared: result.cleared,
      }));
    } catch (err) {
      console.error('notifications-scheduler: fatal', err);
      throw err;
    }
  },
} satisfies ExportedHandler<Env>;
