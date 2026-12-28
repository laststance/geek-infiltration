import { access, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { describe, expect, test } from 'vitest'

const VERCEL_RUNTIME_MODULE_PATHS = [
  'api/auth/github/callback.ts',
  'api/auth/github/start.ts',
  'api/auth/logout.ts',
  'api/auth/session.ts',
  'api/cron/keep-session-store-active.ts',
  'api/github/graphql.ts',
  'server/auth/environment.ts',
  'server/auth/session.ts',
  'server/auth/sessionStore.ts',
  'server/auth/utils/describeErrorForLog.ts',
  'server/auth/utils/parseStoredAuthSession.ts',
  'server/auth/utils/readFreshAuthSession.ts',
  'server/auth/utils/readValidatedAuthSession.ts',
  'server/auth/utils/requestGitHubToken.ts',
]

describe('Vercel Node ESM runtime compatibility', () => {
  test('keeps every deployed BFF relative import resolvable after TypeScript emits JavaScript', async () => {
    // Arrange
    const projectRootPath = process.cwd()

    // Act
    const runtimeModuleSources = await Promise.all(
      VERCEL_RUNTIME_MODULE_PATHS.map((modulePath) =>
        readFile(resolve(projectRootPath, modulePath), 'utf8'),
      ),
    )
    const extensionlessRelativeImports = runtimeModuleSources.flatMap(
      (moduleSource) =>
        Array.from(
          moduleSource.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]/g),
          (match) => match[1],
        ).filter((moduleSpecifier) => !moduleSpecifier.endsWith('.js')),
    )

    // Assert
    expect(extensionlessRelativeImports).toEqual([])
  })

  test('runs the session store cron once a day on a path that has a deployed Function', async () => {
    // Arrange
    const projectRootPath = process.cwd()

    // Act
    const vercelConfig: unknown = JSON.parse(
      await readFile(resolve(projectRootPath, 'vercel.json'), 'utf8'),
    )

    // Assert
    expect(vercelConfig).toMatchObject({
      crons: [
        { path: '/api/cron/keep-session-store-active', schedule: '0 5 * * *' },
      ],
    })
    await expect(
      access(resolve(projectRootPath, 'api/cron/keep-session-store-active.ts')),
    ).resolves.toBeUndefined()
  })
})
