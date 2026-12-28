// @vitest-environment node

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

type RedisSetOptions = {
  ex?: number
  keepTtl?: boolean
  nx?: boolean
  xx?: boolean
}

const redisMock = vi.hoisted(() => {
  const values = new Map<string, unknown>()

  return {
    delete: vi.fn(async (key: string) => Number(values.delete(key))),
    // Runs the only script in use: delete a key when it still holds the given value.
    eval: vi.fn(async (_script: string, [key]: string[], [value]: string[]) =>
      key !== undefined && values.get(key) === value
        ? Number(values.delete(key))
        : 0,
    ),
    get: vi.fn(
      async (key: string): Promise<unknown> => values.get(key) ?? null,
    ),
    set: vi.fn(
      async (key: string, value: unknown, options?: RedisSetOptions) => {
        // Redis answers null when NX or XX stops the write.
        if (options?.nx && values.has(key)) return null
        if (options?.xx && !values.has(key)) return null
        values.set(key, value)
        return 'OK'
      },
    ),
    values,
  }
})

vi.mock('@upstash/redis', () => ({
  Redis: {
    fromEnv: () => ({
      del: redisMock.delete,
      eval: redisMock.eval,
      get: redisMock.get,
      set: redisMock.set,
    }),
  },
}))

import githubOAuthCallbackFunction from '../api/auth/github/callback.js'
import githubOAuthStartFunction from '../api/auth/github/start.js'
import authLogoutFunction from '../api/auth/logout.js'
import authSessionFunction from '../api/auth/session.js'
import githubGraphqlFunction from '../api/github/graphql.js'

const LOGIN_TIME = new Date('2027-01-05T00:00:00Z')
const SESSION_KEY = 'geek-infiltration:session:abc'
const SESSION_COOKIE: [string, string] = [
  'Cookie',
  '__Host-geek-infiltration-session=abc',
]

/**
 * Stands in for GitHub with its real token rules: each refresh token works once, and a refresh also
 * ends the old access token.
 * @returns Fetch replacement plus the token state that tests change or inspect.
 * @example
 * vi.stubGlobal('fetch', createFakeGitHub().fetch)
 */
function createFakeGitHub() {
  const state = {
    accessToken: 'access-1',
    graphqlAccessTokens: [] as string[],
    onRefresh: async () => {},
    refreshCount: 0,
    refreshToken: 'refresh-1',
    tokenEndpointStatus: 200,
  }

  const nameNextToken = (kind: string) => `${kind}-${state.refreshCount + 1}`

  const issueToken = () =>
    Response.json({
      access_token: state.accessToken,
      expires_in: 28_800,
      refresh_token: state.refreshToken,
      refresh_token_expires_in: 15_897_600,
      token_type: 'bearer',
    })

  const fetch = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      if (input.toString() === 'https://github.com/login/oauth/access_token') {
        if (state.tokenEndpointStatus !== 200) {
          return new Response('<html>Unicorn!</html>', {
            status: state.tokenEndpointStatus,
          })
        }

        const body = new URLSearchParams(init?.body?.toString())
        if (body.get('grant_type') !== 'refresh_token') return issueToken()

        state.refreshCount += 1
        if (body.get('refresh_token') !== state.refreshToken) {
          return Response.json({ error: 'bad_refresh_token' })
        }
        state.accessToken = nameNextToken('access')
        state.refreshToken = nameNextToken('refresh')
        await state.onRefresh()
        return issueToken()
      }

      const accessToken = new Headers(init?.headers)
        .get('authorization')
        ?.replace('Bearer ', '')
      state.graphqlAccessTokens.push(accessToken ?? '')
      if (accessToken !== state.accessToken) {
        return Response.json({ message: 'Bad credentials' }, { status: 401 })
      }
      return Response.json({ data: { viewer: { login: 'octocat' } } })
    },
  )

  return { fetch, state }
}

/** Builds the same GraphQL request the timeline sends. */
function createGraphqlRequest() {
  return new Request('https://app.example.com/api/github/graphql', {
    body: JSON.stringify({ query: 'query { viewer { login } }' }),
    headers: [SESSION_COOKIE],
    method: 'POST',
  })
}

/** Stores a session whose access token expires eight hours after login. */
function storeExpiringSession() {
  redisMock.values.set(SESSION_KEY, {
    githubAccessToken: 'access-1',
    githubTokenRefresh: {
      accessTokenExpiresAtMs: new Date('2027-01-05T08:00:00Z').getTime(),
      refreshToken: 'refresh-1',
    },
  })
}

/** Logs in through the real OAuth routes and returns the browser's session cookie. */
async function logIn() {
  const startResponse = await githubOAuthStartFunction.fetch(
    new Request('https://app.example.com/api/auth/github/start'),
  )
  const authorizationUrl = new URL(startResponse.headers.get('location') ?? '')
  const callbackResponse = await githubOAuthCallbackFunction.fetch(
    new Request(
      `https://app.example.com/api/auth/github/callback?code=github-code&state=${authorizationUrl.searchParams.get('state')}`,
      {
        headers: {
          Cookie: startResponse.headers.get('set-cookie')?.split(';')[0] ?? '',
        },
      },
    ),
  )
  return (
    callbackResponse.headers
      .get('set-cookie')
      ?.match(/__Host-geek-infiltration-session=[^;,]+/)?.[0] ?? ''
  )
}

describe('Staying logged in when GitHub access tokens expire after eight hours', () => {
  beforeEach(() => {
    vi.stubEnv('GITHUB_CLIENT_ID', 'github-client-id')
    vi.stubEnv('GITHUB_CLIENT_SECRET', 'github-client-secret')
    vi.stubEnv(
      'GEEK_INFILTRATION_SESSION_SECRET',
      'test-session-secret-with-at-least-32-characters',
    )
    // Only the clock is fake, so the waits between parallel requests stay real.
    vi.useFakeTimers({ now: LOGIN_TIME, toFake: ['Date'] })
    redisMock.values.clear()
    redisMock.delete.mockClear()
    redisMock.get.mockClear()
    redisMock.set.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  test('keeps loading GitHub data nine hours after login without a new login', async () => {
    // Arrange
    const github = createFakeGitHub()
    vi.stubGlobal('fetch', github.fetch)
    const sessionCookie = await logIn()
    vi.setSystemTime(new Date('2027-01-05T09:00:00Z'))

    // Act
    const response = await githubGraphqlFunction.fetch(
      new Request('https://app.example.com/api/github/graphql', {
        body: JSON.stringify({ query: 'query { viewer { login } }' }),
        headers: { Cookie: sessionCookie },
        method: 'POST',
      }),
    )

    // Assert
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      data: { viewer: { login: 'octocat' } },
    })
    expect(github.state.graphqlAccessTokens).toEqual(['access-2'])
    expect([...redisMock.values.values()]).toEqual([
      {
        githubAccessToken: 'access-2',
        githubTokenRefresh: {
          accessTokenExpiresAtMs: new Date('2027-01-05T17:00:00Z').getTime(),
          refreshToken: 'refresh-2',
        },
      },
    ])
  })

  test('keeps the seven-day session limit when the token is refreshed', async () => {
    // Arrange
    vi.stubGlobal('fetch', createFakeGitHub().fetch)
    storeExpiringSession()
    vi.setSystemTime(new Date('2027-01-05T09:00:00Z'))

    // Act
    await githubGraphqlFunction.fetch(createGraphqlRequest())

    // Assert
    expect(redisMock.set).toHaveBeenCalledWith(
      'geek-infiltration:session:abc',
      expect.objectContaining({ githubAccessToken: 'access-2' }),
      { keepTtl: true, xx: true },
    )
  })

  test('refreshes once when the timeline sends 16 requests at the same time', async () => {
    // Arrange
    const github = createFakeGitHub()
    vi.stubGlobal('fetch', github.fetch)
    storeExpiringSession()
    vi.setSystemTime(new Date('2027-01-05T09:00:00Z'))

    // Act
    const responses = await Promise.all(
      Array.from({ length: 16 }, async () =>
        githubGraphqlFunction.fetch(createGraphqlRequest()),
      ),
    )

    // Assert
    expect(responses.map((response) => response.status)).toEqual(
      Array.from({ length: 16 }, () => 200),
    )
    expect(github.state.refreshCount).toBe(1)
  })

  test('does not refresh a token that is still valid for hours', async () => {
    // Arrange
    const github = createFakeGitHub()
    vi.stubGlobal('fetch', github.fetch)
    storeExpiringSession()
    vi.setSystemTime(new Date('2027-01-05T07:54:00Z'))

    // Act
    const response = await githubGraphqlFunction.fetch(createGraphqlRequest())

    // Assert
    expect(response.status).toBe(200)
    expect(github.state.refreshCount).toBe(0)
    expect(github.state.graphqlAccessTokens).toEqual(['access-1'])
  })

  test('repeats a request whose token was ended by a refresh in another request', async () => {
    // Arrange
    const github = createFakeGitHub()
    vi.stubGlobal('fetch', github.fetch)
    storeExpiringSession()
    // Another Function refreshed after this request read the old token from Redis.
    redisMock.get.mockImplementationOnce(async (key) => {
      const staleSession = redisMock.values.get(key)
      github.state.accessToken = 'access-2'
      github.state.refreshToken = 'refresh-2'
      redisMock.values.set(key, {
        githubAccessToken: 'access-2',
        githubTokenRefresh: {
          accessTokenExpiresAtMs: new Date('2027-01-05T15:55:00Z').getTime(),
          refreshToken: 'refresh-2',
        },
      })
      return staleSession
    })
    vi.setSystemTime(new Date('2027-01-05T07:54:59Z'))

    // Act
    const response = await githubGraphqlFunction.fetch(createGraphqlRequest())

    // Assert
    expect(response.status).toBe(200)
    expect(github.state.graphqlAccessTokens).toEqual(['access-1', 'access-2'])
  })

  test('signs the user out when GitHub no longer accepts the refresh token', async () => {
    // Arrange
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const github = createFakeGitHub()
    github.state.refreshToken = 'replaced-elsewhere'
    vi.stubGlobal('fetch', github.fetch)
    storeExpiringSession()
    vi.setSystemTime(new Date('2027-01-05T09:00:00Z'))

    // Act
    const response = await githubGraphqlFunction.fetch(createGraphqlRequest())
    const sessionResponse = await authSessionFunction.fetch(
      new Request('https://app.example.com/api/auth/session', {
        headers: [SESSION_COOKIE],
      }),
    )

    // Assert
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'authentication_required' })
    expect(await sessionResponse.json()).toEqual({ authenticated: false })
    expect(github.state.graphqlAccessTokens).toEqual([])
    expect(consoleError.mock.calls).toEqual([
      [
        'GitHub token refresh failed',
        'GitHubTokenRequestError: GitHub token request failed: bad_refresh_token',
      ],
    ])
  })

  test('keeps using the current token when GitHub login is down shortly before expiry', async () => {
    // Arrange
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const github = createFakeGitHub()
    github.state.tokenEndpointStatus = 503
    vi.stubGlobal('fetch', github.fetch)
    storeExpiringSession()
    vi.setSystemTime(new Date('2027-01-05T07:58:00Z'))

    // Act
    const response = await githubGraphqlFunction.fetch(createGraphqlRequest())

    // Assert
    expect(response.status).toBe(200)
    expect(github.state.graphqlAccessTokens).toEqual(['access-1'])
  })

  test('keeps using the current token when a parallel refresh hangs shortly before expiry', async () => {
    // Arrange
    const github = createFakeGitHub()
    vi.stubGlobal('fetch', github.fetch)
    storeExpiringSession()
    redisMock.values.set('geek-infiltration:refresh-lock:abc', 'locked')
    vi.setSystemTime(new Date('2027-01-05T07:58:00Z'))
    // The lock stays taken while more than the longest allowed wait passes.
    redisMock.set.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date('2027-01-05T07:58:13Z'))
      return null
    })

    // Act
    const response = await githubGraphqlFunction.fetch(createGraphqlRequest())

    // Assert
    expect(response.status).toBe(200)
    expect(github.state.graphqlAccessTokens).toEqual(['access-1'])
  })

  test('answers with an error instead of waiting forever when a parallel refresh hangs past expiry', async () => {
    // Arrange
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const github = createFakeGitHub()
    vi.stubGlobal('fetch', github.fetch)
    storeExpiringSession()
    redisMock.values.set('geek-infiltration:refresh-lock:abc', 'locked')
    vi.setSystemTime(new Date('2027-01-05T09:00:00Z'))
    // The lock stays taken while more than the longest allowed wait passes.
    redisMock.set.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date('2027-01-05T09:00:13Z'))
      return null
    })

    // Act
    const response = await githubGraphqlFunction.fetch(createGraphqlRequest())

    // Assert
    expect(response.status).toBe(502)
    expect(github.state.graphqlAccessTokens).toEqual([])
    expect(consoleError.mock.calls).toEqual([
      [
        'GitHub GraphQL proxy failed',
        'Error: GitHub token refresh did not finish in time',
      ],
    ])
  })

  test('recovers without a new login after GitHub login was down past expiry', async () => {
    // Arrange
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const github = createFakeGitHub()
    github.state.tokenEndpointStatus = 503
    vi.stubGlobal('fetch', github.fetch)
    storeExpiringSession()
    vi.setSystemTime(new Date('2027-01-05T09:00:00Z'))

    // Act
    const responseDuringOutage = await githubGraphqlFunction.fetch(
      createGraphqlRequest(),
    )
    github.state.tokenEndpointStatus = 200
    const responseAfterOutage = await githubGraphqlFunction.fetch(
      createGraphqlRequest(),
    )

    // Assert
    expect(responseDuringOutage.status).toBe(502)
    expect(responseAfterOutage.status).toBe(200)
    expect(consoleError.mock.calls[0]).toEqual([
      'GitHub token refresh failed',
      'GitHubTokenRequestError: GitHub token request failed: HTTP 503',
    ])
  })

  test('leaves the lock of the next refresh alone when a slow refresh outlives its own lock', async () => {
    // Arrange
    const github = createFakeGitHub()
    github.state.onRefresh = async () => {
      redisMock.values.set('geek-infiltration:refresh-lock:abc', 'next-owner')
    }
    vi.stubGlobal('fetch', github.fetch)
    storeExpiringSession()
    vi.setSystemTime(new Date('2027-01-05T09:00:00Z'))

    // Act
    const response = await githubGraphqlFunction.fetch(createGraphqlRequest())

    // Assert
    expect(response.status).toBe(200)
    expect(redisMock.values.get('geek-infiltration:refresh-lock:abc')).toBe(
      'next-owner',
    )
  })

  test('stays logged out when the user logs out while a refresh is running', async () => {
    // Arrange
    const github = createFakeGitHub()
    github.state.onRefresh = async () => {
      await authLogoutFunction.fetch(
        new Request('https://app.example.com/api/auth/logout', {
          headers: [SESSION_COOKIE],
          method: 'POST',
        }),
      )
    }
    vi.stubGlobal('fetch', github.fetch)
    storeExpiringSession()
    vi.setSystemTime(new Date('2027-01-05T09:00:00Z'))

    // Act
    const response = await githubGraphqlFunction.fetch(createGraphqlRequest())

    // Assert
    expect(response.status).toBe(401)
    expect(redisMock.values.size).toBe(0)
  })

  test('keeps users logged in whose session was stored before token refresh existed', async () => {
    // Arrange
    const github = createFakeGitHub()
    vi.stubGlobal('fetch', github.fetch)
    redisMock.values.set('geek-infiltration:session:abc', 'access-1')
    vi.setSystemTime(new Date('2027-01-05T09:00:00Z'))

    // Act
    const response = await githubGraphqlFunction.fetch(createGraphqlRequest())

    // Assert
    expect(response.status).toBe(200)
    expect(github.state.refreshCount).toBe(0)
    expect(github.state.graphqlAccessTokens).toEqual(['access-1'])
  })

  test('refreshes once for parallel requests in local development without Redis', async () => {
    // Arrange
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '')
    const github = createFakeGitHub()
    vi.stubGlobal('fetch', github.fetch)
    const sessionCookie = await logIn()
    vi.setSystemTime(new Date('2027-01-05T09:00:00Z'))

    // Act
    const responses = await Promise.all(
      Array.from({ length: 3 }, async () =>
        githubGraphqlFunction.fetch(
          new Request('https://app.example.com/api/github/graphql', {
            body: JSON.stringify({ query: 'query { viewer { login } }' }),
            headers: { Cookie: sessionCookie },
            method: 'POST',
          }),
        ),
      ),
    )

    // Assert
    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200,
    ])
    expect(github.state.refreshCount).toBe(1)
    expect(redisMock.set).not.toHaveBeenCalled()
  })
})
