import type { AuthSession } from '../sessionStore.js'

/**
 * Validates a Redis value before the session store trusts it as GitHub credentials.
 * @param storedValue - Value decoded by `@upstash/redis`, or null after the session expired.
 * @returns
 * - Session with refresh data when GitHub issued an expiring token
 * - Session with only the access token when it does not expire
 * - Null when the value is missing or has an unknown shape
 * @example
 * parseStoredAuthSession({ githubAccessToken: 'token' }) // => { githubAccessToken: 'token' }
 * parseStoredAuthSession(null) // => null
 */
export function parseStoredAuthSession(
  storedValue: unknown,
): AuthSession | null {
  // Sessions created before token refresh existed hold only the access token.
  if (typeof storedValue === 'string') return { githubAccessToken: storedValue }

  // Expired IDs and unknown shapes fail closed.
  if (
    storedValue === null ||
    typeof storedValue !== 'object' ||
    !('githubAccessToken' in storedValue) ||
    typeof storedValue.githubAccessToken !== 'string'
  ) {
    return null
  }

  const { githubAccessToken } = storedValue
  // Non-expiring access tokens have nothing to refresh.
  if (
    !('githubTokenRefresh' in storedValue) ||
    storedValue.githubTokenRefresh === null ||
    typeof storedValue.githubTokenRefresh !== 'object' ||
    !('accessTokenExpiresAtMs' in storedValue.githubTokenRefresh) ||
    typeof storedValue.githubTokenRefresh.accessTokenExpiresAtMs !== 'number' ||
    !('refreshToken' in storedValue.githubTokenRefresh) ||
    typeof storedValue.githubTokenRefresh.refreshToken !== 'string'
  ) {
    return { githubAccessToken }
  }

  const { accessTokenExpiresAtMs, refreshToken } =
    storedValue.githubTokenRefresh
  return {
    githubAccessToken,
    githubTokenRefresh: { accessTokenExpiresAtMs, refreshToken },
  }
}
