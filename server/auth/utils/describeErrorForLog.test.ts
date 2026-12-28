// @vitest-environment node

import { Redis } from '@upstash/redis'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { describeErrorForLog } from './describeErrorForLog.js'

describe('Server log safety for authentication failures', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('keeps the GitHub token and session ID out of logs when Redis rejects a session write', async () => {
    // Arrange
    // The real client is used because it puts the whole command into its error message.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { error: 'ERR max requests limit exceeded' },
          { status: 400 },
        ),
      ),
    )
    const redis = new Redis({
      token: 'abc',
      url: 'https://redis.example.com',
    })
    const redisError: unknown = await redis
      .set('geek-infiltration:session:secret-session-id', 'gho_secret_token')
      .catch((error: unknown) => error)

    // Act
    const description = describeErrorForLog(redisError)

    // Assert
    expect(String(redisError)).toContain('gho_secret_token')
    expect(description).toBe('UpstashError: ERR max requests limit exceeded')
  })

  test('names the network failure when the Redis host no longer exists', () => {
    // Arrange
    const networkError = new TypeError('fetch failed', {
      cause: Object.assign(
        new Error('getaddrinfo ENOTFOUND redis.example.com'),
        { code: 'ENOTFOUND' },
      ),
    })

    // Act
    const description = describeErrorForLog(networkError)

    // Assert
    expect(description).toBe('TypeError: fetch failed (ENOTFOUND)')
  })

  test('hides thrown values that are not errors because their content is unknown', () => {
    // Arrange
    const thrownValue = 'gho_secret_token'

    // Act
    const description = describeErrorForLog(thrownValue)

    // Assert
    expect(description).toBe('Unknown error')
  })
})
