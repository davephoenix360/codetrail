/**
 * GitHub API client (proxied through the CodeTrail Cloudflare Worker).
 *
 * We never call api.github.com directly from the app. All calls go through
 * the worker at EXPO_PUBLIC_CODETRAIL_EXCHANGE_URL so:
 *   - The access token never leaves our infra boundary
 *   - We get one place to handle rate limiting, error mapping, and logging
 *   - We can swap the GitHub API for a cached version later without
 *     touching the app
 */

const EXCHANGE_URL = process.env.EXPO_PUBLIC_CODETRAIL_EXCHANGE_URL ?? '';

if (__DEV__ && !EXCHANGE_URL) {
  console.warn(
    '[github-api] EXPO_PUBLIC_CODETRAIL_EXCHANGE_URL is not set — all API calls will fail',
  );
}

// ---------------------------------------------------------------------------
// Types (mirror the worker's response shapes — kept in sync manually for now)
// ---------------------------------------------------------------------------

export interface GitHubUser {
  /** Stable, unique GitHub user ID. Used as the Firestore doc ID everywhere. */
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string;
  bio: string | null;
  publicRepos: number;
  followers: number;
  following: number;
}

export interface GitHubRepo {
  id: number;
  name: string;
  fullName: string;
  description: string | null;
  language: string | null;
  stars: number;
  updatedAt: string; // ISO 8601
  isPrivate: boolean;
  /** Last push, ISO 8601. Missing if the deployed Worker predates it. */
  pushedAt?: string | null;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Thrown when the worker returns a non-2xx or the network call fails. */
export class GitHubApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'GitHubApiError';
  }
}

// ---------------------------------------------------------------------------
// Core fetch helper
// ---------------------------------------------------------------------------

const TIMEOUT_MS = 20_000;
/** The feed makes many GitHub calls on the Worker, so it gets longer. */
const FEED_TIMEOUT_MS = 45_000;

interface RequestOptions {
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
}

async function postToWorker<T>(
  path: string,
  body: Record<string, unknown>,
  { signal, timeoutMs = TIMEOUT_MS }: RequestOptions = {},
): Promise<T> {
  // React Native never times requests out itself, so a dropped connection
  // would leave the screen loading forever.
  const controller = new AbortController();
  const cancel = () => controller.abort();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    cancel();
  }, timeoutMs);
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel);
  try {
    return await sendToWorker<T>(path, body, controller.signal);
  } catch (e) {
    if (timedOut) {
      throw new GitHubApiError('That took too long. Check your connection and try again.');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

async function sendToWorker<T>(
  path: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<T> {
  if (!EXCHANGE_URL) {
    throw new GitHubApiError('Worker URL is not configured (EXPO_PUBLIC_CODETRAIL_EXCHANGE_URL)');
  }

  let response: Response;
  try {
    response = await fetch(EXCHANGE_URL + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    // Network error (offline, DNS, etc.)
    const msg = e instanceof Error ? e.message : 'Unknown network error';
    throw new GitHubApiError(`Network error reaching worker: ${msg}`);
  }

  if (!response.ok) {
    // Worker returns { error: "..." } on non-2xx. Try to surface that.
    let workerMessage: string | undefined;
    try {
      const errBody = (await response.json()) as { error?: string };
      workerMessage = errBody.error;
    } catch {
      // body wasn't JSON
    }
    throw new GitHubApiError(
      workerMessage ?? `Worker returned HTTP ${response.status}`,
      response.status,
    );
  }

  return (await response.json()) as T;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Swap the one-time code from GitHub's sign-in page for an access token. */
export async function exchangeCode(code: string, redirectUri: string): Promise<string> {
  const { accessToken } = await postToWorker<{ accessToken: string }>('/', { code, redirectUri });
  return accessToken;
}

/**
 * Trimmed shape for a public GitHub user (e.g. someone you're adding as
 * a friend). Returned by the worker's `/user/lookup` endpoint.
 */
export interface GitHubPublicUser {
  id: number;
  login: string;
  avatarUrl: string;
  htmlUrl: string;
  name: string | null;
}

/** Look up a public GitHub user by login. Returns 404 if no such user. */
export async function getUserByLogin(
  accessToken: string,
  login: string,
): Promise<GitHubPublicUser> {
  return postToWorker<GitHubPublicUser>('/user/lookup', { accessToken, login });
}

/**
 * Fetch the authenticated GitHub user's profile.
 */
export async function getCurrentUser(accessToken: string): Promise<GitHubUser> {
  return postToWorker<GitHubUser>('/user', { accessToken });
}

/**
 * List the authenticated user's public repos, sorted by most recently updated.
 * Returns up to 100 — for users with more, we'd need to paginate.
 */
export async function listMyRepos(
  accessToken: string,
  signal?: AbortSignal,
): Promise<GitHubRepo[]> {
  return postToWorker<GitHubRepo[]>('/user/repos', { accessToken }, { signal });
}

/**
 * Trimmed commit shape returned by the worker. We only need the date
 * (and the SHA for debugging). The worker returns up to 100 commits
 * in the window, newest-first.
 */
export interface GitHubCommitDate {
  sha: string;
  date: string; // ISO 8601
}

/**
 * List commits in a repo authored by the given user, since the given date.
 *
 * Used by lib/streak.ts to compute the user's commit activity. GitHub's
 * `author` filter is server-side, so we don't get co-authored noise.
 *
 * `since` should be an ISO 8601 string. GitHub treats it as exclusive
 * (commits AT that exact moment are not included). We pass an
 * ISO-formatted "30 days ago midnight" for the streak window.
 */
export async function getRepoCommits(
  accessToken: string,
  owner: string,
  repo: string,
  author: string,
  since: string,
  signal?: AbortSignal,
): Promise<GitHubCommitDate[]> {
  return postToWorker<GitHubCommitDate[]>(
    '/repos/commits',
    { accessToken, owner, repo, author, since },
    { signal },
  );
}

// ---------------------------------------------------------------------------
// Friends feed (Phase 3)
// ---------------------------------------------------------------------------

/** One feed entry returned by the worker's /friends/feed endpoint. */
export interface FeedEntry {
  friend: {
    githubId: number;
    login: string;
    avatarUrl: string;
    htmlUrl?: string;
    isOnCodeTrail: boolean;
    friendUid: string | null;
  };
  repo: {
    fullName: string;
    commitCount: number; // commits in the busiest repo
    totalCommits: number; // total across all repos for this friend-day
    latestSha: string;
    latestMessage: string;
  };
  date: string; // YYYY-MM-DD (UTC for MVP)
}

export interface FeedResponse {
  fetchedAt: string;
  entries: FeedEntry[];
  rateLimited: boolean;
  failedFriends: number[];
}

/**
 * Aggregate a friends list's recent commits into a feed.
 *
 * The worker fans out: for each friend, list their recently-pushed
 * public repos, then fetch commits in each repo. Returns per-friend
 * per-day entries (newest first).
 */
export async function getFriendFeed(
  accessToken: string,
  friends: {
    githubId: number;
    login: string;
    avatarUrl?: string;
    htmlUrl?: string;
    isOnCodeTrail?: boolean;
    friendUid?: string | null;
  }[],
  options: { days?: number; maxFriends?: number } = {},
): Promise<FeedResponse> {
  return postToWorker<FeedResponse>(
    '/friends/feed',
    {
      accessToken,
      friends,
      ...(options.days !== undefined ? { days: options.days } : {}),
      ...(options.maxFriends !== undefined ? { maxFriends: options.maxFriends } : {}),
    },
    { timeoutMs: FEED_TIMEOUT_MS },
  );
}
