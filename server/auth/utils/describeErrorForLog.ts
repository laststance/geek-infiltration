/**
 * Turns a caught error into one log line without credentials.
 *
 * Exists because `@upstash/redis` appends the rejected command to its error message, and that
 * command holds the GitHub token or session ID. Called by auth and cron routes in their `catch`
 * before `console.error`. Never log the raw error or its `stack`: both repeat the message.
 *
 * @param error - Value caught by a server route.
 * @returns Error name and message, plus the network error code when the request never arrived.
 * @example
 * describeErrorForLog(new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }))
 * // => 'TypeError: fetch failed (ENOTFOUND)'
 */
export function describeErrorForLog(error: unknown) {
  // Thrown non-errors have unknown content, so none of it is safe to print.
  if (!(error instanceof Error)) return 'Unknown error'

  const [messageWithoutCommand] = error.message.split(', command was:')
  const description = `${error.name}: ${messageWithoutCommand}`
  const { cause } = error

  // Node's fetch reports DNS and connection failures only through `cause.code`.
  if (
    cause !== null &&
    typeof cause === 'object' &&
    'code' in cause &&
    typeof cause.code === 'string'
  ) {
    return `${description} (${cause.code})`
  }

  return description
}
