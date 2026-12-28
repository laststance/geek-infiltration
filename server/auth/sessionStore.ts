import { Redis } from '@upstash/redis'
import { randomBytes, randomUUID } from 'node:crypto'

import {
  LAST_KEPT_ACTIVE_STORAGE_KEY,
  MILLISECONDS_PER_SECOND,
  RANDOM_TOKEN_BYTE_LENGTH,
  REFRESH_LOCK_MAX_AGE_SECONDS,
  REFRESH_LOCK_STORAGE_KEY_PREFIX,
  SESSION_MAX_AGE_SECONDS,
  SESSION_STORAGE_KEY_PREFIX,
} from './constants.js'
import { parseStoredAuthSession } from './utils/parseStoredAuthSession.js'

export type AuthSession = {
  githubAccessToken: string
  /** Present only when the GitHub OAuth App issues expiring access tokens. */
  githubTokenRefresh?: {
    accessTokenExpiresAtMs: number
    refreshToken: string
  }
}

type LocalAuthSession = {
  expiresAtMs: number
  session: AuthSession
}

type LocalRefreshLock = {
  expiresAtMs: number
  ownerId: string
}

// Redis must compare and delete in one step, or another request could take the lock in between.
const RELEASE_OWN_LOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`

/**
 * Stores GitHub credentials in Redis when OAuth completes so the browser receives only a random session ID.
 * @returns Shared store used by OAuth callback, session validation, GraphQL proxy, logout, and cron routes.
 * @example
 * authSessionStore.create('github-token')
 */
class AuthSessionStore {
  private readonly localSessions = new Map<string, LocalAuthSession>()
  private readonly localRefreshLocks = new Map<string, LocalRefreshLock>()

  /**
   * Selects a process-local store only for Vite development when Upstash credentials are intentionally absent.
   * @returns True for local development without Redis configuration; false for Vercel and production.
   * @example
   * authSessionStore uses Redis when UPSTASH_REDIS_REST_URL is defined
   */
  private shouldUseLocalMemory() {
    return (
      process.env.NODE_ENV === 'development' &&
      (!process.env.UPSTASH_REDIS_REST_URL ||
        !process.env.UPSTASH_REDIS_REST_TOKEN)
    )
  }

  /**
   * Creates a server-side credential record after GitHub OAuth succeeds.
   * @param session - GitHub credentials that must remain server-side.
   * @returns Cryptographically random browser session ID with a matching expiring Redis record.
   * @example
   * await authSessionStore.create({ githubAccessToken: 'github-token' }) // => 'random-session-id'
   */
  async create(session: AuthSession) {
    const sessionId = randomBytes(RANDOM_TOKEN_BYTE_LENGTH).toString(
      'base64url',
    )
    // Local Vite can authenticate without provisioning cloud infrastructure.
    if (this.shouldUseLocalMemory()) {
      this.localSessions.set(sessionId, {
        expiresAtMs:
          Date.now() + SESSION_MAX_AGE_SECONDS * MILLISECONDS_PER_SECOND,
        session,
      })
      return sessionId
    }

    const redis = Redis.fromEnv()
    await redis.set(`${SESSION_STORAGE_KEY_PREFIX}${sessionId}`, session, {
      ex: SESSION_MAX_AGE_SECONDS,
    })
    return sessionId
  }

  /**
   * Resolves a browser session ID only when an authenticated BFF route needs the GitHub credential.
   * @param sessionId - Opaque random ID read from the HttpOnly cookie.
   * @returns Server-side GitHub credential, or null after logout, expiry, or an unknown ID.
   * @example
   * await authSessionStore.read('random-session-id') // => { githubAccessToken: 'github-token' }
   */
  async read(sessionId: string): Promise<AuthSession | null> {
    // Local development mirrors Redis TTL semantics inside the Vite process.
    if (this.shouldUseLocalMemory()) {
      const localSession = this.localSessions.get(sessionId)
      // Missing and expired records are deleted and treated as signed-out sessions.
      if (!localSession || localSession.expiresAtMs <= Date.now()) {
        this.localSessions.delete(sessionId)
        return null
      }

      return localSession.session
    }

    const redis = Redis.fromEnv()
    const storedValue = await redis.get<unknown>(
      `${SESSION_STORAGE_KEY_PREFIX}${sessionId}`,
    )

    return parseStoredAuthSession(storedValue)
  }

  /**
   * Replaces the credentials after a token refresh without extending the seven-day session.
   * @param sessionId - Opaque random ID of the session being refreshed.
   * @param session - New GitHub credentials.
   * @returns False when logout or expiry removed the session meanwhile; it must stay signed out.
   * @example
   * await authSessionStore.replace('random-session-id', { githubAccessToken: 'new-token' }) // => true
   */
  async replace(sessionId: string, session: AuthSession) {
    // Local development mirrors Redis XX and KEEPTTL.
    if (this.shouldUseLocalMemory()) {
      const localSession = this.localSessions.get(sessionId)
      // A session deleted by logout must not come back.
      if (!localSession) return false

      this.localSessions.set(sessionId, { ...localSession, session })
      return true
    }

    const redis = Redis.fromEnv()
    const result = await redis.set(
      `${SESSION_STORAGE_KEY_PREFIX}${sessionId}`,
      session,
      { keepTtl: true, xx: true },
    )
    return result !== null
  }

  /**
   * Lets one request at a time refresh a session, because GitHub accepts each refresh token once.
   * The lock expires by itself, so a crashed Function cannot block the session.
   * @param sessionId - Opaque random ID of the session to refresh.
   * @returns Owner ID that releases the lock, or null when another request already refreshes.
   * @example
   * await authSessionStore.acquireRefreshLock('random-session-id') // => 'owner-id'
   */
  async acquireRefreshLock(sessionId: string) {
    const ownerId = randomUUID()
    // One Vite process handles every local request, so a process-local lock is enough.
    if (this.shouldUseLocalMemory()) {
      const currentLock = this.localRefreshLocks.get(sessionId)
      // An unexpired lock belongs to another request.
      if (currentLock && currentLock.expiresAtMs > Date.now()) return null

      this.localRefreshLocks.set(sessionId, {
        expiresAtMs:
          Date.now() + REFRESH_LOCK_MAX_AGE_SECONDS * MILLISECONDS_PER_SECOND,
        ownerId,
      })
      return ownerId
    }

    const redis = Redis.fromEnv()
    const result = await redis.set(
      `${REFRESH_LOCK_STORAGE_KEY_PREFIX}${sessionId}`,
      ownerId,
      { ex: REFRESH_LOCK_MAX_AGE_SECONDS, nx: true },
    )
    return result === null ? null : ownerId
  }

  /**
   * Frees the refresh lock early so the next request can refresh or retry at once.
   * A request slower than the lock's lifetime leaves the lock of the next owner alone.
   * @param sessionId - Opaque random ID whose lock the caller acquired.
   * @param ownerId - Value returned by `acquireRefreshLock`.
   * @returns Resolves after the caller's own lock is gone.
   * @example
   * await authSessionStore.releaseRefreshLock('random-session-id', 'owner-id')
   */
  async releaseRefreshLock(sessionId: string, ownerId: string) {
    // Local locks live in the same process as local sessions.
    if (this.shouldUseLocalMemory()) {
      if (this.localRefreshLocks.get(sessionId)?.ownerId === ownerId) {
        this.localRefreshLocks.delete(sessionId)
      }
      return
    }

    const redis = Redis.fromEnv()
    await redis.eval(
      RELEASE_OWN_LOCK_SCRIPT,
      [`${REFRESH_LOCK_STORAGE_KEY_PREFIX}${sessionId}`],
      [ownerId],
    )
  }

  /**
   * Deletes the server-side credential record when the account menu logs the user out.
   * @param sessionId - Opaque random ID read before its cookie is expired.
   * @returns Resolves after Redis invalidates the session.
   * @example
   * await authSessionStore.delete('random-session-id')
   */
  async delete(sessionId: string) {
    // Local development invalidates the in-process record just like Redis DEL.
    if (this.shouldUseLocalMemory()) {
      this.localSessions.delete(sessionId)
      return
    }

    const redis = Redis.fromEnv()
    await redis.del(`${SESSION_STORAGE_KEY_PREFIX}${sessionId}`)
  }

  /**
   * Overwrites one timestamp when the daily cron route runs, so Upstash counts the database as in use.
   * It writes because login needs a working write too.
   * @returns Resolves after Redis stores the current time.
   * @example
   * await authSessionStore.keepActive()
   */
  async keepActive() {
    // Process-local sessions have no database that can be deleted.
    if (this.shouldUseLocalMemory()) return

    const redis = Redis.fromEnv()
    await redis.set(LAST_KEPT_ACTIVE_STORAGE_KEY, new Date().toISOString())
  }
}

export const authSessionStore = new AuthSessionStore()
