import {
  ACCESS_TOKEN_REFRESH_MARGIN_MS,
  REFRESH_WAIT_INTERVAL_MS,
  REFRESH_WAIT_TIMEOUT_MS,
  SESSION_COOKIE_NAME,
} from '../constants.js'
import { readCookie } from '../cookies.js'
import { authSessionStore } from '../sessionStore.js'
import type { AuthSession } from '../sessionStore.js'
import { describeErrorForLog } from './describeErrorForLog.js'
import {
  GitHubTokenRequestError,
  requestGitHubToken,
} from './requestGitHubToken.js'

/**
 * Decides whether a stored session needs a refresh before its access token goes to GitHub.
 * @param session - Session read from the store.
 * @returns True from five minutes before expiry; false for tokens that never expire.
 * @example
 * isRefreshDue({ githubAccessToken: 'token' }) // => false
 */
function isRefreshDue(session: AuthSession) {
  if (!session.githubTokenRefresh) return false

  return (
    Date.now() >=
    session.githubTokenRefresh.accessTokenExpiresAtMs -
      ACCESS_TOKEN_REFRESH_MARGIN_MS
  )
}

/**
 * Decides whether a request can go on without a refresh when GitHub's token endpoint is down.
 * @param session - Session read from the store.
 * @returns True until the access token expires, and always for tokens that never expire.
 * @example
 * isAccessTokenStillValid({ githubAccessToken: 'token' }) // => true
 */
function isAccessTokenStillValid(session: AuthSession) {
  if (!session.githubTokenRefresh) return true

  return Date.now() < session.githubTokenRefresh.accessTokenExpiresAtMs
}

/**
 * Refreshes the GitHub token for the one request that holds the refresh lock.
 * @param sessionId - Opaque session ID whose lock the caller holds.
 * @returns
 * - Refreshed session, or the current one when GitHub is unreachable but the token still works
 * - Null when the session ended or GitHub no longer accepts its refresh token
 * @throws When the refresh fails and the old access token has expired too.
 * @example
 * await refreshAsLockHolder('random-session-id')
 */
async function refreshAsLockHolder(sessionId: string) {
  const session = await authSessionStore.read(sessionId)
  // Another request may have refreshed or ended the session before this one got the lock.
  if (!session?.githubTokenRefresh || !isRefreshDue(session)) return session

  let refreshedSession: AuthSession
  try {
    refreshedSession = await requestGitHubToken({
      grant_type: 'refresh_token',
      refresh_token: session.githubTokenRefresh.refreshToken,
    })
  } catch (error) {
    console.error('GitHub token refresh failed', describeErrorForLog(error))
    // GitHub will never accept this refresh token again, so only a new login helps.
    if (
      error instanceof GitHubTokenRequestError &&
      error.code === 'bad_refresh_token'
    ) {
      await authSessionStore.delete(sessionId)
      return null
    }

    // During a GitHub outage the old access token keeps working until it expires.
    if (isAccessTokenStillValid(session)) return session
    throw error
  }

  // Logout during the refresh wins over the new token.
  const isSessionStillActive = await authSessionStore.replace(
    sessionId,
    refreshedSession,
  )
  return isSessionStillActive ? refreshedSession : null
}

/**
 * Returns a session whose GitHub token is safe to use, refreshing it before it expires.
 *
 * The GraphQL proxy calls this for every request. The app sends many requests at once and GitHub
 * ends both old tokens on refresh, so one request refreshes while the others wait for its result.
 *
 * @param request - Same-origin BFF request carrying an optional HttpOnly session cookie.
 * @returns Usable session, or null when the user must log in.
 * @throws When Redis fails, or when the token expired and could not be refreshed in time.
 * @example
 * await readFreshAuthSession(request) // => { githubAccessToken: 'github-token' }
 */
export async function readFreshAuthSession(request: Request) {
  const sessionId = readCookie(request, SESSION_COOKIE_NAME)
  // Requests without the protected cookie are always anonymous.
  if (!sessionId) return null

  const waitDeadlineMs = Date.now() + REFRESH_WAIT_TIMEOUT_MS
  while (true) {
    const session = await authSessionStore.read(sessionId)
    // Most requests stop here because the token stays valid for hours.
    if (!session || !isRefreshDue(session)) return session

    const lockOwnerId = await authSessionStore.acquireRefreshLock(sessionId)
    if (lockOwnerId) {
      try {
        return await refreshAsLockHolder(sessionId)
      } finally {
        await authSessionStore.releaseRefreshLock(sessionId, lockOwnerId)
      }
    }

    // A holder that never finishes must not keep this request open forever.
    if (Date.now() >= waitDeadlineMs) {
      if (isAccessTokenStillValid(session)) return session
      throw new Error('GitHub token refresh did not finish in time')
    }
    await new Promise((resolve) => {
      setTimeout(resolve, REFRESH_WAIT_INTERVAL_MS)
    })
  }
}
