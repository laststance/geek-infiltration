import {
  GITHUB_OAUTH_TOKEN_URL,
  GITHUB_REQUEST_TIMEOUT_MS,
  MILLISECONDS_PER_SECOND,
} from '../constants.js'
import { readGitHubOAuthEnvironment } from '../environment.js'
import type { AuthSession } from '../sessionStore.js'

/** Carries GitHub's OAuth error code so callers can tell a dead refresh token from an outage. */
export class GitHubTokenRequestError extends Error {
  readonly code: string

  constructor(code: string) {
    super(`GitHub token request failed: ${code}`)
    this.name = 'GitHubTokenRequestError'
    this.code = code
  }
}

/**
 * Gets GitHub credentials when the OAuth callback exchanges a code or an expiring session is refreshed.
 * @param grantParameters - Grant-specific fields; client credentials are added here.
 * @returns Credentials ready for the session store, with refresh data only for expiring tokens.
 * @throws {GitHubTokenRequestError} When GitHub rejects the grant or answers without a token.
 * @example
 * await requestGitHubToken({ grant_type: 'refresh_token', refresh_token: 'ghr_token' })
 */
export async function requestGitHubToken(
  grantParameters: Record<string, string>,
): Promise<AuthSession> {
  const { clientId, clientSecret } = readGitHubOAuthEnvironment()
  const response = await fetch(GITHUB_OAUTH_TOKEN_URL, {
    body: new URLSearchParams({
      ...grantParameters,
      client_id: clientId,
      client_secret: clientSecret,
    }),
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    method: 'POST',
    signal: AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS),
  })
  // Outage pages are not JSON, so the status is the only usable cause.
  if (!response.ok) throw new GitHubTokenRequestError(`HTTP ${response.status}`)

  const payload: unknown = await response.json()
  // GitHub reports OAuth errors with HTTP 200 and an `error` field instead of a token.
  if (
    payload === null ||
    typeof payload !== 'object' ||
    !('access_token' in payload) ||
    typeof payload.access_token !== 'string'
  ) {
    const code =
      payload !== null &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof payload.error === 'string'
        ? payload.error
        : 'no access token in response'
    throw new GitHubTokenRequestError(code)
  }

  const githubAccessToken = payload.access_token
  // OAuth Apps with token expiration off return neither field.
  if (
    !('refresh_token' in payload) ||
    typeof payload.refresh_token !== 'string' ||
    !('expires_in' in payload) ||
    typeof payload.expires_in !== 'number'
  ) {
    return { githubAccessToken }
  }

  return {
    githubAccessToken,
    githubTokenRefresh: {
      accessTokenExpiresAtMs:
        Date.now() + payload.expires_in * MILLISECONDS_PER_SECOND,
      refreshToken: payload.refresh_token,
    },
  }
}
