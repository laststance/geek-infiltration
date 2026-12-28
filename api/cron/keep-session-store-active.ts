import {
  HTTP_STATUS_INTERNAL_SERVER_ERROR,
  HTTP_STATUS_UNAUTHORIZED,
} from '../../server/auth/constants.js'
import { authSessionStore } from '../../server/auth/sessionStore.js'
import { describeErrorForLog } from '../../server/auth/utils/describeErrorForLog.js'

/**
 * Sends one request a day to the session Redis database so Upstash does not delete it.
 *
 * Upstash deletes Free tier databases after about 30 days without requests, which breaks login.
 * Vercel Cron calls this route on the schedule in `vercel.json`, with `CRON_SECRET` as a bearer token.
 *
 * @param request - GET request from Vercel Cron.
 * @returns 200 after the write, 401 for any other caller, or 500 when Redis fails.
 * @example
 * await keepSessionStoreActiveFunction.fetch(
 *   new Request('https://app.test/api/cron/keep-session-store-active', {
 *     headers: { Authorization: 'Bearer cron-secret' },
 *   }),
 * )
 */
async function keepSessionStoreActive(request: Request) {
  const cronSecret = process.env.CRON_SECRET

  // A missing secret must reject everyone instead of accepting "Bearer undefined".
  if (
    !cronSecret ||
    request.headers.get('authorization') !== `Bearer ${cronSecret}`
  ) {
    return Response.json(
      { error: 'unauthorized' },
      {
        headers: { 'Cache-Control': 'no-store' },
        status: HTTP_STATUS_UNAUTHORIZED,
      },
    )
  }

  try {
    await authSessionStore.keepActive()

    return Response.json(
      { active: true },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (error) {
    // A 500 marks the cron run as failed in Vercel, so a broken Redis shows up before a user logs in.
    console.error(
      'Session store keep-active failed',
      describeErrorForLog(error),
    )
    return Response.json(
      { error: 'session_store_unavailable' },
      {
        headers: { 'Cache-Control': 'no-store' },
        status: HTTP_STATUS_INTERNAL_SERVER_ERROR,
      },
    )
  }
}

const keepSessionStoreActiveFunction = {
  fetch: keepSessionStoreActive,
}

export default keepSessionStoreActiveFunction
