# Geek Infiltration

GitHub activity timeline and release feed for the developers you follow and the
repositories you star.

🚧 This project is a work in progress. The current Production deployment is
available at [geek-infiltration.vercel.app](https://geek-infiltration.vercel.app).

## Architecture

- The frontend remains a Vite + React single-page application.
- Same-origin Vercel Functions act as a small backend-for-frontend (BFF) for
  GitHub OAuth and GraphQL requests.
- GitHub OAuth credentials stay in Vercel environment variables. GitHub access
  tokens stay in seven-day server-side sessions backed by Upstash Redis.
- The browser receives only an opaque session ID in a `Secure`, `HttpOnly`,
  `SameSite=Lax` cookie. No GitHub token is returned to or bundled into the SPA.
- During local development, Vite mounts the same Function handlers as
  middleware. The `server/` directory is shared server code, not a separately
  started service.

## Local development

This project runs on Node.js `v24.18.0` and pnpm `11.17.0` (see
`packageManager` in `package.json`).

### Setup

Install dependencies and create your own `.env.local`. Git ignores this file:

```sh
pnpm install
cp .env.sample .env.local
```

Login needs a GitHub OAuth App that you own.
[Register a new one](https://github.com/settings/applications/new) with these
values:

- Application name: any public name, for example `Geek Infiltration Local`
- Homepage URL: `http://localhost:3005`
- Authorization callback URL:
  `http://localhost:3005/api/auth/github/callback`
- Expire user access tokens: deselect it if GitHub offers the option. OAuth Apps
  registered from January 5, 2027 always expire tokens. This app does not refresh
  tokens yet
  ([#1307](https://github.com/laststance/geek-infiltration/issues/1307)), so
  with such an OAuth App, log out and log in again after eight hours.

Then generate a client secret on the page of your OAuth App and fill in
`.env.local`:

| Variable                           | Value                                                                   |
| ---------------------------------- | ----------------------------------------------------------------------- |
| `GITHUB_CLIENT_ID`                 | Client ID of your OAuth App                                             |
| `GITHUB_CLIENT_SECRET`             | Client secret of your OAuth App                                         |
| `GEEK_INFILTRATION_SESSION_SECRET` | Output of `openssl rand -base64 48`; encrypts the transient OAuth state |
| `GITHUB_REDIRECT_URI`              | `http://localhost:3005`, already set in `.env.sample`                   |

You do not need a Vercel account or Upstash Redis. Never prefix these values
with `VITE_`; Vite exposes those variables to browser code.

### Start

Release the project port before starting the canonical local server:

```sh
pnpm dlx kill-port@2.0.1 3005
pnpm dev
```

The machine-local `kill-port 3005` command is equivalent when it is installed.

Open [http://localhost:3005](http://localhost:3005). There is no separate
command for `server/`; `pnpm dev` starts both the SPA and its local BFF adapter.

Local sessions live in the memory of the Vite process, so restarting Vite logs
you out.

`GITHUB_REDIRECT_URI` may contain the application origin. The BFF always adds
`/api/auth/github/callback`, which keeps the authorize and token-exchange values
identical.

## Production deployment

Vercel automatically creates a Production deployment when `main` is pushed.
Production uses a separate GitHub OAuth App whose callback URL is
`https://geek-infiltration.vercel.app/api/auth/github/callback`.

The Vercel commands in this README work only for members of the `laststance`
Vercel team.

Define the four variables from the setup table in the Vercel Production
environment, using `https://geek-infiltration.vercel.app` for
`GITHUB_REDIRECT_URI`. Production also needs these server-only variables, which
must not have a `VITE_` prefix either:

| Variable                   | Value                                                             |
| -------------------------- | ----------------------------------------------------------------- |
| `UPSTASH_REDIS_REST_URL`   | REST URL of the Upstash Redis database that stores sessions       |
| `UPSTASH_REDIS_REST_TOKEN` | REST token of that database                                       |
| `CRON_SECRET`              | Output of `openssl rand -hex 32`; Vercel Cron sends it to the BFF |

Upstash deletes Free tier databases after about 30 days without requests, and
login fails without the database. Vercel Cron calls
`/api/cron/keep-session-store-active` once a day to prevent that. If login fails,
check the Function logs for `GitHub OAuth callback failed` or
`Session store keep-active failed`.

Inspect the latest Production deployment and its public session endpoint with:

```sh
pnpm dlx vercel@56.3.2 list --environment production --scope laststance
curl -sS https://geek-infiltration.vercel.app/api/auth/session
```

The signed-out health response is `{ "authenticated": false }`.

## Verification

```sh
pnpm validate
pnpm exec vitest run
pnpm playwright
```

`pnpm validate` runs ESLint fixes, TypeScript checking, and the Vite build.
Review the working tree afterward because lint fixes may update files.

Members of the `laststance` Vercel team can also build the Vercel Functions:

```sh
pnpm dlx vercel@56.3.2 link --yes --team laststance --project geek-infiltration
pnpm dlx vercel@56.3.2 pull --yes --environment=production --scope laststance
pnpm dlx vercel@56.3.2 build --prod --scope laststance
```

After a Production deploy, complete a real GitHub login and confirm both
`/app` and `/releases`; builds and mocked tests do not prove the OAuth App
configuration.

## Authentication API

- `GET /api/auth/github/start` creates OAuth state and PKCE values.
- `GET /api/auth/github/callback` exchanges the code and creates the session.
- `GET /api/auth/session` returns `{ "authenticated": boolean }` only.
- `POST /api/auth/logout` expires the session.
- `POST /api/github/graphql` proxies GitHub GraphQL with the server-owned token.
- `GET /api/cron/keep-session-store-active` writes to Redis once a day; only
  Vercel Cron can call it.

## License

MIT

## Contributors ✨

Thanks goes to these wonderful people ([emoji key](https://allcontributors.org/docs/en/emoji-key)):

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tr>
    <td align="center"><a href="http://ryota-murakami.github.io/"><img src="https://avatars1.githubusercontent.com/u/5501268?s=400&u=7bf6b1580b95930980af2588ef0057f3e9ec1ff8&v=4?s=100" width="100px;" alt=""/><br /><sub><b>ryota-murakami</b></sub></a><br /><a href="https://github.com/laststance/vite-react-ts-extended/laststance/vite-react-ts-extended/commits?author=ryota-murakami" title="Code">💻</a> <a href="https://github.com/laststance/vite-react-ts-extended/laststance/vite-react-ts-extended/commits?author=ryota-murakami" title="Documentation">📖</a> <a href="https://github.com/laststance/vite-react-ts-extended/laststance/vite-react-ts-extended/commits?author=ryota-murakami" title="Tests">⚠️</a></td>
  </tr>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

This project follows the [all-contributors](https://github.com/all-contributors/all-contributors) specification. Contributions of any kind welcome!
