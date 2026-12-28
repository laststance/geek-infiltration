import { createApi } from '@reduxjs/toolkit/query/react'
import { graphqlRequestBaseQuery } from '@rtk-query/graphql-request-base-query'

import { readAuthSession } from '@/auth/readAuthSession'

import { GITHUB_GRAPHQL_ENDPOINT } from './endpoint'

const HTTP_STATUS_UNAUTHORIZED = 401

const githubGraphqlBaseQuery = graphqlRequestBaseQuery({
  // The default error shape drops the HTTP status that tells sign-out from other failures.
  customErrors: ({ message, name, response, stack }) => ({
    message,
    name,
    stack,
    status: response.status,
  }),
  url: GITHUB_GRAPHQL_ENDPOINT,
})

/**
 * Sends every GitHub query through the BFF and leaves the app when the server session has ended.
 *
 * Route loaders check the session only on navigation, so without this an open timeline would keep
 * showing errors after GitHub stops accepting the refresh token.
 *
 * @param queryArguments - GraphQL document and variables from a generated endpoint.
 * @param queryApi - RTK Query lifecycle API.
 * @param extraOptions - Endpoint-specific options.
 * @returns The unchanged query result; the page navigates to the landing page after sign-out.
 * @example
 * createApi({ baseQuery: baseQueryWithSignOut, endpoints: () => ({}) })
 */
const baseQueryWithSignOut: typeof githubGraphqlBaseQuery = async (
  queryArguments,
  queryApi,
  extraOptions,
) => {
  const result = await githubGraphqlBaseQuery(
    queryArguments,
    queryApi,
    extraOptions,
  )

  // GitHub can also answer 401 for a live session, where a redirect would loop back to the app.
  if (
    result.error?.status === HTTP_STATUS_UNAUTHORIZED &&
    !(await readAuthSession())
  ) {
    // A full page load also drops the signed-out user's cached GitHub results.
    window.location.replace('/')
  }

  return result
}

export const api = createApi({
  baseQuery: baseQueryWithSignOut,
  endpoints: () => ({}),
  reducerPath: 'api',
})
