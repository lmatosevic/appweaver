# Security

Appweaver provides a comprehensive security system with multiple authentication methods, role-based authorization,
OAuth2 social login, two-factor authentication, reCAPTCHA, Cloudflare Turnstile, and account management. All security
features are configurable and can be enabled/disabled independently.

---

## Authentication methods

Appweaver supports five authentication methods that can be used independently or combined:

| Method       | Config flag                                         | Header/mechanism                                                                                  |
| ------------ | --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| JWT (Bearer) | Always enabled                                      | `Authorization: Bearer <token>`                                                                   |
| HTTP Basic   | `SECURITY_BASIC_ENABLED`                            | `Authorization: Basic <base64>`                                                                   |
| API Key      | `SECURITY_API_KEY_ENABLED`                          | `x-api-key: <id><delimiter><secret>`                                                              |
| OAuth2       | Per-provider flags                                  | Browser redirect flow                                                                             |
| Wallet       | `BLOCKCHAIN_AUTH_ENABLED` (`@appweaver/blockchain`) | A sign-in message signed by a blockchain wallet (EIP-4361), see [wallet sign-in](#wallet-sign-in) |

When multiple methods are enabled, the authentication middleware tries each in order. A request is authenticated if any
one method succeeds. If no credentials are present for any method, a 401 error is returned.

### Route authentication configuration

Routes specify which auth methods they accept:

```ts
const config = {
  // Accept only JWT
  create: {
    auth: ['jwt']
  },

  // Accept JWT or API key
  query: {
    auth: ['jwt', 'apiKey']
  },

  // Public route (no auth required)
  find: {
    public: true
  }
};
```

---

## JWT authentication

JWT is the primary authentication method. Appweaver uses RSA (RS256) by default but supports symmetric HMAC (HS256)
if `SECURITY_JWT_SECRET` is set.

### Key management

- RSA 2048-bit key pair generated automatically when the key files are missing and `SECURITY_JWT_AUTO_GENERATE_KEYS`
  is `true`, its default in the `dev`, `local` and `test` environments only: in production every instance would sign
  with keys of its own, so without the keys or a secret the application fails to start with `CONFIGURATION_INVALID`
- Keys stored at `SECURITY_JWT_PUBLIC_KEY_PATH` and `SECURITY_JWT_PRIVATE_KEY_PATH` (default: `./storage/__keys__/`)
- Generated keys are written with owner-only permissions (`0600` for the private key, `0700` for its directory)
- The default `STORAGE_RESERVED_PATHS` value (`['__keys__']`) makes the `__keys__` directory unusable by the file
  storage layer, so uploads can never overwrite the default key location
- If `SECURITY_JWT_SECRET` is set, HMAC signing is used instead of RSA; the secret takes 32 characters or more
  (`openssl rand -base64 48`), a shorter one being brute-forced offline from any issued token
- **Several servers**: every instance signs and verifies with the same key, and the default key files are on the
  local disk of one of them, which a second server or a Kubernetes pod does not share (the storage directory holds
  nothing else once the files are in a bucket, see [storage](./storage.md#running-on-several-servers)). Give the key
  as a secret variable instead of files in the storage directory: `SECURITY_JWT_SECRET` from the secret store of the
  platform (a Kubernetes `Secret` as an environment variable), or, to keep RS256, the same key pair mounted into
  every instance from a secret, with `SECURITY_JWT_PUBLIC_KEY_PATH` and `SECURITY_JWT_PRIVATE_KEY_PATH` pointing at
  it. Never commit the keys or bake them into the image

### Token lifetimes and refresh rotation

The access token lives `SECURITY_JWT_EXPIRES_IN` (`15m`), the refresh token `SECURITY_JWT_REFRESH_EXPIRES_IN` (`30d`),
unless the refresh tokens are turned off (see [without refresh tokens](#without-refresh-tokens)).
A refresh token carries an ID (`jti`) and the session it belongs to (`sid`), and is used once: `POST /auth/refresh`
answers a new pair, and the session store keeps the IDs of the current refresh tokens of every session for the
refresh lifetime (see [session store](#session-store)). The token a refresh replaced is
still accepted for `SECURITY_JWT_REFRESH_REUSE_GRACE` (`15s`), for the refreshes concurrent with its own (the tabs of
a browser sharing a cookie, a retry after a lost answer):
each forks the session into a chain of its own, and each new token goes on with its chain, so every client keeps
refreshing. A session keeps at most 10 chains, dropping the one refreshed least recently, and the chains whose token
expired. Any later use of a replaced token means it was copied, by a thief or by the user, and the store cannot tell
which of the two holds the current token: the session ends, the user is signed out of every session (`logoutAt`) and
the refresh answers `401 AUTH_REFRESH_TOKEN_REUSED`. With `SECURITY_JWT_REFRESH_REUSE_SIGN_OUT=session` only the
session of the token ends and the other devices of the user stay signed in, while the access token of the ended
session, the one of a thief included, is accepted until it expires (`SECURITY_JWT_EXPIRES_IN`). A token of a session the store no longer
holds (expired, evicted, or without `sid`) answers `401 AUTH_INVALID_TOKEN`, without a sign-out. A
client keeps the last refresh token it received, and refreshes once at a time.

A refresh issues the tokens of the scope a sign-in of the user would have now: the `enroll` scope once a forced user
has to enrol a method (the grace period ended, or a role of `forcedRoles` was added), the `twoFactor` scope when the
user has to pass 2FA and the session did not (the refresh token of a session that passed 2FA, or skipped it on a
trusted device, carries `tfa`), ending the session. A client handles the answer of a refresh like the one of a login.
The tokens carry their issue time in milliseconds (`iatMs`), so a token issued before a logout, even within the same
second, is refused.

#### Session store

The sessions are kept in the store set by `SECURITY_SESSION_STORE_PROVIDER`, each holding only token IDs, never a
token, with the ID of its user and the user agent of the sign-in:

- **`memory`**: stores the sessions with a TTL in the `Memory` provider, under `refresh:<sid>`, and the session IDs
  of every user under `refresh:user:<userId>`. Selected by `auto`
  with a `Memory` the instances share (`MEMORY_PROVIDER=redis`), and without a database. With the in-process memory
  the sessions are lost on a restart and not shared by the instances, so every user signs in again.
- **`database`**: stores the sessions in the `AuthSession` model, so they outlive a restart and are shared by the
  instances without Redis. Selected by `auto` with a database while the memory is kept in the process. A refresh
  writes the session only over the version it read, and the `authSessions` maintenance job deletes the expired ones.
  The model is added to the schema only while this store may be selected (`auto` or `database`, or
  `database.keepTables` lists `AuthSession`) and the application has an auth model. It has no routes.
- **`none`**: no session is kept, see [without sessions](#without-sessions).

`auto` is resolved in each environment, so a project on Redis in production and on the in-process memory in its tests
keeps the `AuthSession` table for the latter: set `memory` to leave the table out. Switching the store adds or
removes the model, so run `weaver generate` and create a migration afterwards. The sessions are not moved between the
stores: the users of the sessions left behind sign in again.

After an upgrade to a version with this store, `weaver generate` adds the `AuthSession` model to a project with an
auth model: create and apply its migration before the application starts, since a sign-in stores its session there.

#### Without sessions

`SECURITY_SESSION_STORE_PROVIDER=none` keeps no session, for an API that stores nothing for a sign-in. The tokens are
signed and verified as before, and `POST /auth/refresh` still answers a new pair, but nothing is replaced or tracked:

- A refresh token is accepted until it expires, however often it was used, and each use answers another one, so a
  copied token renews itself for as long as it is used. A reuse is not detected (`AUTH_REFRESH_TOKEN_REUSED` is never
  answered, `SECURITY_JWT_REFRESH_REUSE_GRACE` and `SECURITY_JWT_REFRESH_REUSE_SIGN_OUT` do nothing).
- The session routes (`/auth/sessions`) are left out, so one device cannot be signed out alone.
- `POST /auth/logout` and a password change still refuse every token of the user at once (`logoutAt`), which is the
  only way to stop a copied token.

Keep both tokens short to make up for it, around 5 minutes:

```env
SECURITY_SESSION_STORE_PROVIDER=none
SECURITY_JWT_EXPIRES_IN=5m
SECURITY_JWT_REFRESH_EXPIRES_IN=5m
```

A copied token nobody refreshes is then refused within 5 minutes, and a client stays signed in by refreshing before
its tokens expire, signing in again after a longer pause. Nothing enforces these lifetimes, since the right ones
depend on how the application is used and deployed: the default refresh lifetime (`30d`) applies until it is set. With
`SECURITY_JWT_REFRESH_EXPIRES_IN` equal to `SECURITY_JWT_EXPIRES_IN` a refresh token lives no longer than the access
token it came with. A longer refresh lifetime belongs with a session store, and an API whose clients never refresh
turns the refresh tokens off (see [without refresh tokens](#without-refresh-tokens)).

#### Without refresh tokens

`SECURITY_JWT_REFRESH_ENABLED=false` issues access tokens only, for an API whose clients sign in again instead of
refreshing (machine clients, short-lived tools, a gateway holding the session):

```env
SECURITY_JWT_REFRESH_ENABLED=false
SECURITY_JWT_EXPIRES_IN=15m
```

- Every route answering the tokens (`POST /auth/login`, `/auth/exchange-token`, `/auth/change-password`, a wallet
  sign-in, the 2FA verification) answers the access token with an empty `refreshToken` and a `refreshExpiresIn` of
  `0`, so the shape of the answer stays the same.
- `POST /auth/refresh` is left out, of the API, its OpenAPI document and the generated client (no
  `client.auth.refresh`), and `AuthService.refreshTokens` refuses every token with `AUTH_INVALID_TOKEN`, a refresh
  token issued before the option was turned off included.
- No session is kept, whatever the session store: the session routes (`/auth/sessions`) are left out, an access token
  carries no `sid`, and `SECURITY_JWT_REFRESH_EXPIRES_IN`, `SECURITY_JWT_REFRESH_REUSE_GRACE` and
  `SECURITY_JWT_REFRESH_REUSE_SIGN_OUT` do nothing. Set `SECURITY_SESSION_STORE_PROVIDER=none` with it to leave the
  `AuthSession` table out of the schema too.
- A user is signed in for `SECURITY_JWT_EXPIRES_IN`, then signs in again, passing 2FA again unless the device is
  trusted. The lifetime is the whole time a copied token is accepted, short of a logout or a password change
  (`logoutAt`), so it is a trade between that time and how often the users sign in.
- With the [cookies](#cookie-sessions) there is no cookie of a refresh token, and the others live as long as the
  access token. A frontend that lost its CSRF token on a reload reads it from the `XSRF-TOKEN` cookie, or signs in
  again.
- The token endpoint of the [MCP](./mcp.md) OAuth sign-in answers no `refresh_token` and takes the
  `authorization_code` grant only, so an MCP client authorizes again when its access token expires.

#### Sessions of a user

Every sign-in starts a session (a browser, a desktop app, an MCP client), which a user lists and ends one by one:

```
GET    /auth/sessions        -> { sessions: [{ id, label, createdAt, usedAt, expiresAt, current }] }
DELETE /auth/sessions/:id    -> 204, 404 for a session of someone else; `current` ends the one of the request
DELETE /auth/sessions        -> 204, ends every session but the one of the request
```

`label` is the user agent of the sign-in, `usedAt` the last refresh, and `current` marks the session of the request,
read from the `sid` of its access token. Ending a session refuses its refresh token at once, while its access token
is accepted until it expires (`SECURITY_JWT_EXPIRES_IN`, `15m`): no request reads the session store but a refresh
and these three routes, which answer the token of an ended session `401 AUTH_INVALID_TOKEN`, so it neither sees nor
ends the others.
`POST /auth/logout` signs the user out of every session, refusing every token at once (`logoutAt`), so a "sign out
on this device" is `DELETE /auth/sessions/current` and a client dropping its tokens. A session started before
the routes existed (a `memory` store upgraded in place) has no owner: it keeps refreshing and is not listed.

In code, `SessionService` (`@appweaver/web`) has `list(authUser, currentId?)`, `end(authUser, id, currentId?)` and
`endOthers(authUser, currentId?)`, i.e. for an admin route ending the sessions of another user (without a
`currentId`, which is the session the request must still have), and
`AuthService.logout(id)` ends them all.

### Cookie sessions

A browser application talking to the API directly can keep the tokens in `HttpOnly` cookies instead of reading them,
so no script, its own or an injected one, ever holds a token. It is off by default and opt-in per request, so the
bearer tokens of the other clients (mobile, servers, MCP) keep working beside it:

```dotenv
SECURITY_COOKIES_ENABLED=true
```

1. **Sign in** with the `x-auth-cookies: true` header on the request answering the tokens (`POST /auth/login`,
   `/auth/exchange-token`, a wallet sign-in, any route answering the tokens of `AuthService`). The response sets the
   cookies and its body carries no token: `accessToken` and `refreshToken` are empty strings, and `csrfToken` is set.
2. **Send the cookies** with every request (`credentials: 'include'` of `fetch`). A request without credentials of
   its own is authenticated by the cookie of the access token: an `Authorization` header, or an API key on a route
   taking one, authenticates the request alone, whatever cookie the browser adds.
3. **Send the CSRF token** in the `x-csrf-token` header (or `x-xsrf-token`) of every request that is not a `GET`,
   `HEAD` or `OPTIONS`. Without it the request answers `403 AUTH_CSRF_INVALID`. The token is the `csrfToken` of the
   tokens answered, also in their `x-csrf-token` response header and readable from the `XSRF-TOKEN` cookie by a
   script on the site of the API (the default of axios and Angular).
4. **Refresh** with `POST /auth/refresh` and no header: the cookie of the refresh token authenticates it, and the
   response replaces the cookies and answers the `csrfToken` of the session again. It takes no CSRF token, so a
   frontend that lost its CSRF token on a reload gets it by refreshing.
5. **Sign out** with `POST /auth/logout` (every session) or `DELETE /auth/sessions/current` (this one), which remove
   the cookies.

| Cookie          | Holds         | Attributes                                          |
| --------------- | ------------- | --------------------------------------------------- |
| `access_token`  | Access token  | `HttpOnly`, `Path=/`, kept for the refresh lifetime |
| `refresh_token` | Refresh token | `HttpOnly`, `Path=<security.routePrefix>/refresh`   |
| `XSRF-TOKEN`    | CSRF token    | Readable by scripts, `Path=/`                       |

With `APP_HOSTNAME` on HTTPS the cookies are `Secure` and prefixed `__Host-` (`__Host-access_token`,
`__Host-refresh_token`), which a browser takes from this host alone: no other host of the domain and no plain HTTP
response plants tokens of its own, i.e. to have a user work in the account of someone else. A `__Host-` cookie is
sent on every path, so the refresh cookie has `Path=/` there and is read on the refresh route alone. With
`SECURITY_COOKIES_DOMAIN` the hosts of the domain share the cookies, and are trusted to set them: the prefix is
`__Secure-`, and the refresh cookie keeps the path of its route. That path follows the path of `APP_HOSTNAME`
(`https://example.com/api` gives `/api/auth/refresh`), for an API a proxy serves under a prefix.

**CSRF**: the CSRF token is a claim of both tokens (`csrf`), new with every sign-in and kept by the refreshes of its
session, so the tabs of a browser go on with the one they hold. The header is compared with the claim of the token
of the cookie, never with a cookie, so a sibling subdomain setting a cookie gains nothing. A request with a bearer
token needs no CSRF token: another site cannot set the `Authorization` header.

**Where the frontend is**:

| Frontend                                         | Configuration                                                                           |
| ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Same origin as the API, or proxied under it      | The defaults (`SECURITY_COOKIES_SAME_SITE=lax`)                                         |
| Another subdomain (`app.` and `api.example.com`) | The defaults, with the origin of the frontend in `CORS_ORIGIN`                          |
| Another site                                     | `SECURITY_COOKIES_SAME_SITE=none`, `APP_HOSTNAME` on HTTPS, its origin in `CORS_ORIGIN` |

A frontend on another origin needs its origin listed in `CORS_ORIGIN`: a browser refuses the answer of a request
with cookies to an API allowing any origin (`*`). A `*` stands for no method and no header of such a request either,
so once the cookies are enabled the API answers what the `*` of `CORS_METHODS`, `CORS_ALLOWED_HEADERS` and
`CORS_EXPOSED_HEADERS` means by name: the methods, the headers a preflight asks for, and the response headers a
client reads (`x-csrf-token`, `content-disposition`, `etag`, `retry-after`, `x-ratelimit-*`). A list configured
instead is kept, with `x-auth-cookies`, `x-csrf-token` and `x-xsrf-token` allowed beside it; a response header of
your own read by the frontend goes into `CORS_EXPOSED_HEADERS`. The application
fails to start with `SECURITY_COOKIES_SAME_SITE=none` while `APP_HOSTNAME` is not on HTTPS.

The realtime connections need nothing more: `POST /realtime/ticket` and the action calls over HTTP are authenticated
by the cookie like any request, and the WebSocket and the event stream by their ticket, never by a cookie. The MCP
endpoint reads no cookie.

A custom route answering the tokens of `AuthService.generateAuthTokens` or `signIn` at the top level of its body gets
the same cookies. The device token of a trusted device (`rememberDevice`) stays in the body. With the generated
client, `auth: { cookies: true }` does steps 1 to 3 (see [client](./client.md#authentication)).

### Token types and scopes

| Scope       | Purpose               | Access                                                                                    |
| ----------- | --------------------- | ----------------------------------------------------------------------------------------- |
| `Auth`      | Full API access       | All routes except `/refresh`, `/two-factor/challenge`, `/two-factor/verify`               |
| `Refresh`   | Token renewal only    | Only `POST /auth/refresh`                                                                 |
| `TwoFactor` | 2FA verification only | Only `POST /auth/account/two-factor/challenge` and `POST /auth/account/two-factor/verify` |

### JWT payload

```json
{
  "scope": "auth | refresh | twoFactor",
  "source": "password | apiKey | basic | oauth2Google | oauth2Facebook | oauth2X | oauth2Github | oauth2Gitlab | oauth2Linkedin | oauth2Apple | oauth2Microsoft | oauth2Custom",
  "username": "User email (e.g. admin@example.com)",
  "sub": "User ID (e.g. 123)",
  "iat": "Issued at, in seconds (e.g. 1774623924)",
  "exp": "Expiration, in seconds (e.g. 1777215924)",
  "sid": "Session of the tokens of the auth and refresh scopes (e.g. 0198f3a2-6c1e-7b44-9d2a-5a4f3c2b1e0d)",
  "csrf": "CSRF token of the tokens, with security.cookies (e.g. p3Xw9c1Zk7Qe5Tn2Rb8Yd0Lm)"
}
```

### Token validation

On every authenticated request, the server:

1. Verifies the JWT signature of the bearer token, or of the token of the cookie with
   [`security.cookies`](#cookie-sessions), then with its CSRF token on a changing request
2. Loads the user by `sub` (user ID), from the cache when possible. Every update or delete of the auth user, through
   the auth service (logout, password change or reset) or the resource routes, evicts the cached user regardless of
   the cache invalidation strategy
3. Checks that the user is enabled
4. Rejects tokens issued before the user's `logoutAt` (compared in whole seconds)
5. Checks that the token scope allows access to the requested URL

### Auth routes

The auth routes are at `security.routePrefix` (`/auth`) and the account routes at `security.account.routePrefix`
(`/auth/account`), never under the `server.apiPrefix` (`/api`) of the resource routes: a test signs in with
`POST /auth/login` and `{ username, password }`, not `/api/auth/login`.

| Method   | Path                    | Auth                | Description                                                                                                 |
| -------- | ----------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------- |
| `POST`   | `/auth/login`           | Public              | Login with email and password. Returns access + refresh tokens. Rate limited: 12/min per IP, shared.        |
| `POST`   | `/auth/refresh`         | JWT (Refresh scope) | Exchange a refresh token for a new access token. Rate limited: 12/window. Left out with `SECURITY_JWT_REFRESH_ENABLED=false`. |
| `POST`   | `/auth/logout`          | JWT                 | Logout. Sets `logoutAt` timestamp to invalidate all existing tokens.                                        |
| `GET`    | `/auth/me`              | JWT                 | Get the current authenticated user's profile.                                                               |
| `GET`    | `/auth/sessions`        | JWT                 | List the sessions of the user, see [sessions of a user](#sessions-of-a-user).                               |
| `DELETE` | `/auth/sessions/:id`    | JWT                 | End a session, `current` for the one of the request.                                                        |
| `DELETE` | `/auth/sessions`        | JWT                 | End every session but the one of the request.                                                               |
| `POST`   | `/auth/change-password` | Any                 | Change password. Requires current password + new password. Invalidates all tokens. Rate limited: 12/window. |
| `POST`   | `/auth/exchange-token`  | Public              | Exchange a one-time token (OTT), with its `codeVerifier` when issued for one, for the JWTs. 12/window.      |

The routes taking a password (`/auth/change-password`, `/auth/exchange-token`) have a secure rate limit: while its
store fails (Redis down), they answer `503` `MEMORY_UNAVAILABLE` instead of letting the requests through, unless
`rateLimit.secureSkipOnError`. The login is counted by `checkLoginRateLimit` of `@appweaver/web` instead, 12 sign-ins
of an IP address per minute (`LOGIN_RATE_LIMIT`) in the `Memory` provider, shared by every route signing a user in with
a password, the password form of the [authentication pages](#authentication-pages) included, so a second way in
never doubles the guesses. It fails the same way while the store fails, and counts nothing without `rateLimit.enabled`
or for an address of `rateLimit.allowList`. The address is the one of the connection unless `server.trustProxy` names
the proxies in front of the server (their IPs or CIDR ranges, or a number of hops), whose `X-Forwarded-For` then gives
it; `true` lets a client choose its address, and escape the limits, unless the proxy replaces that header. A route of
the application signing a user in with a password calls it before `AuthService.login`:

```ts
await checkLoginRateLimit(request); // RATE_LIMITED (429) past the limit
```

A route checking a password on every request, like the HTTP Basic authentication, counts its failed sign-ins only, so
a client that knows the password is never limited: `assertLoginAllowed(request)` before checking the password, and
`countFailedLogin(request)` once it failed.

`/auth/exchange-token` exchanges the one-time tokens of the OAuth2 sign-in, of the 2FA verification and of the
[authentication pages](#authentication-pages), so it is registered only with an enabled OAuth2 provider, 2FA or
`security.pages`, by `registerExchangeTokenRoute` of `@appweaver/web` (once, whichever registers it first).

A failed login responds with the same `401` `AUTH_INVALID_CREDENTIALS` error whether the user does not exist, is
disabled, or gave a wrong password, so the response does not reveal which accounts exist. HTTP Basic authentication
answers the same failures with its `401` challenge instead.

---

## HTTP Basic authentication

When enabled, requests with an `Authorization: Basic` header are authenticated against the user database.

**Configuration:**

```json
{
  "config": {
    "security": {
      "basic": {
        "enabled": true,
        "realm": "My App",
        "proxyMode": false
      }
    }
  }
}
```

Uses `@fastify/basic-auth` plugin. Extracts Base64-encoded `username:password` from the header and validates against the
user's stored password hash. A user who has to pass 2FA (a user with a method, or every user when it is forced) is
rejected with `AUTH_FORBIDDEN`, since the password alone would skip the second factor; such a user authenticates with a
JWT or an API key. The failed sign-ins count with those of `/auth/login` (`LOGIN_RATE_LIMIT`, 12 per minute of an IP
address): past them, the requests of the address answer `429` `RATE_LIMITED` until the window ends, so the header does
not lift the limit of the password guesses.

---

## API key authentication

API keys provide long-lived, per-user credentials for programmatic access.

### How it works

1. A user signed in with a JWT creates an API key via the CRUD endpoints of `/api-keys`
2. The server generates a 64-character random secret of letters and digits and stores its SHA256 hash
3. The full key is returned once as `{id}{delimiter}{secret}` (e.g. `42AKa1b2c3d4...`)
4. Subsequent reads show only a masked version of the secret, its first and last 4 characters: `a1b2...e5f6`
5. On each request, the server extracts the key from the header, parses `id` and `secret`, hashes the secret, and
   compares against the stored hash

### API key format

```
{id}{SECURITY_API_KEY_DELIMITER}{secret}
```

Default delimiter is `AK`, so a key looks like: `42AKa1b2c3d4e5f6...`

### API key model

| Field         | Type          | Description                                          |
| ------------- | ------------- | ---------------------------------------------------- |
| `id`          | int           | Auto-generated ID.                                   |
| `key`         | string        | Whole at creation only, then masked (`a1b2...e5f6`). |
| `keyHash`     | string        | SHA256 hash of the key (stored, hidden from API).    |
| `name`        | string?       | Optional friendly name.                              |
| `description` | string?       | Optional description.                                |
| `enabled`     | boolean       | Whether the key is active.                           |
| `expiresAt`   | dateTime?     | Optional expiration date. Enforced on every request. |
| `roles`       | Role[]?       | The roles of its optional scope.                     |
| `permissions` | Permission[]? | The permissions of its optional scope.               |

### API key scope

A key has the full access of its owner unless it lists a scope, its optional `roles` and `permissions` given by id:

```ts
// POST /api/api-keys, with the JWT of the owner
const _ = {
  name: 'CI deploys',
  roles: [3],
  permissions: [12, { id: 15 }]
};
```

- A role or permission the owner does not hold fails with `403` `AUTH_API_KEY_PERMISSION_DENIED`, whose details list
  the ids not held (`{ roles, permissions }`). Only a call with a current user is checked.
- On every request the owner is narrowed to the roles the key lists, and to the permissions it lists among those roles
  (all the roles of the owner when it lists none), matched against the current roles of the owner, so a key loses
  what its owner loses.
- The narrowed user is the auth user of the request, so the route `roles` and `permissions`, `hasRole`,
  `hasPermission` and the policies apply the scope unchanged. A key listing permissions but no role passes no route
  requiring a role.
- The key routes accept a JWT only, so a key never changes its own scope.

`scopeAuthUser(owner, { roles, permissions })` and `checkApiKeyScope(owner, input)` of `@appweaver/data` do the same
for an application exposing the keys through its own routes.

### API key policy

- Users can only see and manage their own API keys
- `SECURITY_API_KEY_MAX_DURATION` limits how far in the future `expiresAt` can be set, and an update cannot change
  `expiresAt` or the key

### API key routes

`@appweaver/web` registers the routes of `/api-keys` (query, find, create, update, replace and delete, without the
aggregate and export ones) while API keys are enabled. They accept a JWT only, so a request authenticated with an API
key never manages the keys: a leaked key cannot create new ones that outlive its revocation.

`SECURITY_API_KEY_ROUTES_ENABLED=false` leaves them out, so an application exposes its own, with another path, roles
or operations, or none. The service and the policy of `@appweaver/data` still generate, hash and mask the keys and
limit every user to their own:

```ts
// src/resources/api-key/routes.ts
import { createRoutes } from '@appweaver/web';

export default createRoutes({
  modelName: 'ApiKey',
  actions: ['find', 'query', 'create', 'update', 'delete'],
  defaults: { auth: ['jwt'], roles: ['Developer'] }
});
```

**Configuration:**

```json
{
  "config": {
    "security": {
      "apiKey": {
        "enabled": true,
        "headerName": "x-api-key",
        "delimiter": "AK",
        "maxDuration": 7776000000
      }
    }
  }
}
```

---

## OAuth2 authentication

Appweaver supports OAuth2 login with Google, Facebook, X, GitHub, GitLab, LinkedIn, Apple, Microsoft, and a custom
OpenID Connect provider. All of them are built from the same `createOAuth2Plugin` factory and follow the same flow.

### OAuth2 flow

```
1. Client redirects to:
   GET /auth/login/{provider}?redirectToUrl=https://myapp.com/dashboard

2. Server validates redirectToUrl against SECURITY_ALLOWED_REDIRECT_HOSTS
   (400 AUTH_INVALID_REDIRECT_URL otherwise)

3. Server generates a state token (OTT), sets it in the oauth2-redirect-state cookie of the browser and redirects
   to provider:
   -> https://accounts.google.com/o/oauth2/v2/auth?
        client_id=...&
        redirect_uri=https://myapi.com/auth/login/google/callback&
        state={stateToken}&
        scope=profile email&
        response_type=code

4. User authenticates with the provider

5. Provider redirects back to callback:
   GET /auth/login/{provider}/callback?code={authCode}&state={stateToken}

6. Server verifies the state token (one-time use), which must match the oauth2-redirect-state cookie, so a callback
   URL opened in another browser than the one that started the sign-in (a login CSRF) fails with 401
   AUTH_INVALID_TOKEN. A provider posting its callback (Apple, `formPostCallback`) sends no cookie of the API, so its
   state is verified without it
7. Server exchanges the code for an access token with the provider
8. Server fetches user info from the provider
9. Server finds the user by email and invokes the optional checkOAuth2User callback
   (aborts with an error when the callback returns a string or an Error).
   New users are registered unless SECURITY_OAUTH2_REGISTRATION_ENABLED=false
10. Server generates an authentication OTT, flagging it when the password has to be confirmed
11. Server redirects to the original URL with the token:
    -> https://myapp.com/dashboard?token={ott}[&passwordRequired=true]
12. Client exchanges the OTT for JWT tokens, adding the password when it was asked for:
    POST /auth/exchange-token { token: "{ott}", password: "..." }
    -> { accessToken, refreshToken }
13. Server records the provider account in the ConnectedAccount table
```

### Providers

Every provider is disabled by default and enabled with `SECURITY_OAUTH2_<NAME>_ENABLED` plus `_CLIENT_ID` and
`_CLIENT_SECRET` (JSON: `security.oauth2.<name>`). Enabling one registers `GET /auth/login/<name>` and
`/auth/login/<name>/callback`. Register the callback URL `{APP_HOSTNAME}{SECURITY_ROUTE_PREFIX}/login/<name>/callback`
with the provider.

| `<name>`    | Scopes                                    | User info source                            |
| ----------- | ----------------------------------------- | ------------------------------------------- |
| `google`    | `profile`, `email`                        | `googleapis.com/oauth2/v2/userinfo`         |
| `facebook`  | `public_profile`, `email`                 | `graph.facebook.com/me`                     |
| `x`         | `users.read`, `tweet.read`                | `api.x.com/2/users/me`                      |
| `github`    | `read:user`, `user:email`                 | `api.github.com/user`                       |
| `gitlab`    | `read_user`                               | `gitlab.com/api/v4/user`                    |
| `linkedin`  | `openid`, `profile`, `email`              | `api.linkedin.com/v2/userinfo`              |
| `apple`     | `name`, `email`                           | the `id_token` (no endpoint)                |
| `microsoft` | `openid`, `profile`, `email`, `User.Read` | `graph.microsoft.com/v1.0/me`               |
| `custom`    | `openid`, `profile`, `email`              | `{issuer}/protocol/openid-connect/userinfo` |

### Provider anomalies

- **X only releases the email address to approved apps.** The `confirmed_email` field is requested explicitly, but X
  serves it solely to apps granted the email permission in the developer portal — without it the call fails and the
  login is rejected with a 403.
- **Apple's callback is a `POST`** (`response_mode=form_post`), the identity comes from the `id_token`, and the client
  secret is an ES256 JWT signed at startup from `teamId`/`keyId`/the `.p8` key — expiring after
  `clientSecretExpiresIn` seconds, so a longer-running process needs a restart. Set `clientSecret` directly to use your
  own. The name is sent **only on the first authorization**; later logins yield empty `firstName`/`lastName`.
- **GitHub** falls back to `/user/emails` for the primary-verified address when the profile email is private and rejects
  accounts with no verified address.
- **GitLab** self-managed instances need `SECURITY_OAUTH2_GITLAB_BASE_URL` and `_USER_INFO_URL`.
- **Microsoft** uses `SECURITY_OAUTH2_MICROSOFT_TENANT` (default `common`) in its endpoints, and its Graph photo is an
  authenticated binary, so it arrives as `avatarFile` instead of `avatarUrl`.
- **Custom** targets any OpenID Connect provider (Keycloak, Auth0, …) and needs `issuer` instead of preset endpoints.

### Authorization parameters

`security.oauth2.<name>.authorizationParams` adds query parameters to the authorization request of a provider, e.g.
to show the account chooser after a logout instead of signing the user straight back in:

```dotenv
SECURITY_OAUTH2_GOOGLE_AUTHORIZATION_PARAMS=prompt:select_account
SECURITY_OAUTH2_FACEBOOK_AUTHORIZATION_PARAMS=auth_type:reauthenticate
```

`prompt` works with Google, Microsoft, GitHub and OpenID Connect providers (`custom`); Facebook uses `auth_type`.
Parameters the flow sets itself (`client_id`, `redirect_uri`, `state`, `scope`, ...) fail the startup.

### Account takeover protection

An OAuth2 sign-in matches an existing user by email, so a provider account carrying someone else's address must not by
itself unlock a password-protected account. The first time a provider is linked to a user that has a `passwordHash`, the
redirect carries `&passwordRequired=true` and `POST /auth/exchange-token` rejects the token unless
`{ token, password }` is sent. The one-time token is spent either way, so a wrong password means restarting the flow.

Confirmation happens once: the pairing is stored in `ConnectedAccount` and later sign-ins pass through. Users without a
password, and users being registered by the current sign-in, are never asked. There is no flag to switch this off — the
check only ever fires where skipping it would hand the account over. Without a `ConnectedAccount` table there is nowhere
to record the confirmation, so the password is asked on every sign-in instead.

A user **without a password** has nothing to confirm the link with, so a provider account is linked to them only when
the provider verified the address (`UserInfo.emailVerified`), or the provider account is already linked to them;
otherwise the callback fails with `403 OAUTH2_EMAIL_UNVERIFIED`. The providers report it as follows:

| Provider                | `emailVerified`                                                        |
| ----------------------- | ---------------------------------------------------------------------- |
| Google                  | `verified_email` (v2 user info) or `email_verified` (OpenID Connect)   |
| Apple, LinkedIn, custom | the `email_verified` claim (`true` or `"true"`), unverified without it |
| GitLab                  | `confirmed_at` of the user                                             |
| GitHub, X               | always: they return only a verified (confirmed) address                |
| Facebook                | never: the Graph API does not say whether it confirmed the address     |
| Microsoft               | never: Microsoft Graph does not say, and a tenant sets `mail` freely   |

A user registered by an OAuth2 sign-in gets `verifiedEmail` from the provider, so a Facebook or Microsoft user verifies
the address through the account routes like a password user. A local `verifiedEmail: false` does not block the sign-in
of an existing user; the exchange marks the address verified only when the provider verified it.

Whoever registers first with an address the provider did not verify may be someone else than its owner (pre-account
takeover). So when the owner proves an address that was unverified, by a password reset or by a sign-in with a provider
that verified it (on an account without a password or without the password confirming it), every way into the account
set up before is removed: the sessions, the API keys, the other linked provider accounts and wallets, the 2FA methods,
recovery codes and trusted devices, and a verified phone number (`AuthService.claimAccount`). A user who linked a
Facebook or Microsoft account before verifying the address through the account routes keeps it. A provider of an
application (`createOAuth2Plugin`) returns `emailVerified` from its `extractUserInfo`, unverified when left out.

### Connected accounts

`ConnectedAccount` pairs a provider account with a local user: `provider`, `providerAccountId`, `scope`, `lastLoginAt`
(`createdAt` holds the link date) and a relation to the auth model, unique on `[provider, providerAccountId]`. A
provider account belongs to one user only — relinking it elsewhere fails with a 403, also when two first sign-ins race
to create the link.

The table exists when any OAuth2 provider or the [wallet sign-in](#wallet-sign-in) (`blockchain.auth.enabled`) is
enabled; `ConnectedAccount` in `database.keepTables` keeps it after disabling them, like `ApiKey` does for the API
keys. A wallet is an account of the `wallet` provider.

### OAuth2 registration control and hooks

**Disable OAuth2 registration** — set `SECURITY_OAUTH2_REGISTRATION_ENABLED=false` (JSON:
`security.oauth2.registrationEnabled`) to prevent new users from being created during OAuth2 login. Only users that
already exist in the database (matched by email) can then log in via OAuth2; unknown emails receive a 403 error.

**`checkOAuth2User` callback** — an optional callback on `createAuthService` invoked on every OAuth2 login, before a
user is registered or authenticated. It receives the auth source, the user info extracted from the provider, and the
existing auth user (or `null` when the user would be newly registered). Return nothing to proceed, or return a string
or an `Error` to abort the flow with an `OAUTH2_USER_REJECTED` error (403), or an `AppweaverError`, i.e. an
`ApplicationError`, which is thrown as it is:

```ts
// src/resources/user/service.ts
import { ApplicationError, AuthSource } from '@appweaver/common';
import { defineErrors } from '@appweaver/common';
import { createAuthService } from '@appweaver/data';

const UserErrors = defineErrors({
  CompanyAccountRequired: { status: 403, title: 'Company account required' }
});

export default createAuthService({
  modelName: 'User',
  checkOAuth2User: (source, userInfo, authUser) => {
    if (!userInfo.email.endsWith('@mycompany.com')) {
      return new ApplicationError(
        UserErrors.CompanyAccountRequired,
        'Only company accounts are allowed'
      );
    }
    if (!authUser && source === AuthSource.OAuth2Facebook) {
      return 'New accounts cannot be created via Facebook';
    }
    // Return nothing to proceed with registration/login
  },
  registrationData: (source, email, password, additionalData) => ({
    email,
    password,
    name: `${additionalData?.firstName} ${additionalData?.lastName}`
  })
});
```

**User avatar** — `registrationData` and `registrationFiles` receive the provider's picture URL as
`additionalData.avatarUrl` and the downloaded image as `additionalData.avatarFile`
(`{ name, mimeType, size, data: Buffer }`). `SECURITY_OAUTH2_FETCH_AVATAR_ENABLED=false` (JSON:
`security.oauth2.fetchAvatarEnabled`) skips the download, leaving `avatarFile` `undefined`. The download is best-effort:
failures are logged and registration proceeds without the file. Since the URL comes from a profile, it is fetched only
over HTTPS, never from a local host, a private or special-purpose address (loopback, private networks, link-local and
cloud metadata, CGNAT, documentation, benchmarking, multicast and reserved ranges, and the IPv4 address an IPv6
address embeds: IPv4-mapped, IPv4-compatible, NAT64 and 6to4; Teredo refused), a host name being resolved and refused
when any of its addresses is such, the connection made to the checked address (so a second resolution cannot rebind
it), following at most 3 redirects to such URLs (the access token of Microsoft only to the URL itself), within 10
seconds and 5 MB, and kept only as a JPEG, PNG, GIF, WebP or AVIF image. On Bun, whose `fetch` cannot be made to connect
to the checked address, the avatar is never downloaded (`avatarFile` stays `undefined`, a warning logged).

**`registrationFiles` callback** — an optional callback on `createAuthService` that attaches the avatar (or any other
file) to a newly registered user. A file must be linked to an existing resource, so it cannot be part of the
registration payload and is stored right after the user record is created. Return a map of the model's **file fields**
to the files to store; nullish values are skipped, so nothing is stored unless the callback asks for it:

```ts
// src/resources/user/service.ts
export default createAuthService({
  modelName: 'User',
  registrationData: (source, email, password, additionalData) => ({
    email,
    password,
    firstName: additionalData?.firstName ?? ''
  }),
  registrationFiles: (source, additionalData) => ({
    avatar: additionalData?.avatarFile
  })
});
```

The file is validated against the `files.avatar` config of the model (media type, size limit, name pattern, image
processing). Storing it is the best effort: a rejected file is logged and never fails the registration. Outside
registration, use [`FileService.saveBuffer()`](./storage.md#saving-an-in-memory-file).

### Client-side OAuth2 integration example

```ts
// 1. Redirect user to OAuth2 login
window.location.href =
  'https://api.myapp.com/auth/login/google?redirectToUrl=https://myapp.com/auth/callback';

// 2. On the callback page, extract the token from URL params
const params = new URLSearchParams(window.location.search);
const token = params.get('token');

// 3. Exchange the OTT for JWT tokens
const response = await fetch('https://api.myapp.com/auth/exchange-token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token })
});

const { accessToken, refreshToken } = await response.json();

// 4. Use the access token for subsequent requests
fetch('https://api.myapp.com/api/products/query', {
  headers: { Authorization: `Bearer ${accessToken}` }
});
```

### Redirect URL validation

All redirect URLs (for OAuth2, email verification, password reset) are validated against
`SECURITY_ALLOWED_REDIRECT_HOSTS`, by default the host of `APP_HOSTNAME` only. List the hosts of the clients:

```json
{
  "config": {
    "security": {
      "allowedRedirectHosts": ["myapp.com", "admin.myapp.com"]
    }
  }
}
```

`['*']` allows any host, an open redirect: keep it for development. A URL of a scheme running a script or holding a
document (`javascript:`, `vbscript:`, `data:`, `blob:`, `file:`) is rejected whatever its host, while the custom scheme
of a mobile app (`myapp://callback`) is allowed by its host (`callback`).

---

## Wallet sign-in

With `@appweaver/blockchain` and `blockchain.auth.enabled`, a user signs in with a blockchain wallet (Sign-In with
Ethereum, EIP-4361): the server issues a nonce used once, the wallet signs a message naming the website, the chain and
the nonce, and the signature proves the ownership of the address. The config, the checks of a message and the client
side are in [blockchain](./blockchain.md#wallet-sign-in).

| Method   | Path                          | Auth   | Description                                                                                                                             |
| -------- | ----------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/auth/wallet/challenge`      | Public | Issues the nonce and, for an address, the message to sign. Rate limited: 30/window, secure.                                             |
| `POST`   | `/auth/wallet/login`          | Public | Signs in with the signed message, returning the tokens, with the bot checks of `/auth/login`. Rate limited: 12/window, secure.          |
| `POST`   | `/auth/wallet/link/challenge` | JWT    | Issues the nonce linking a wallet to the current user. Rate limited: 30/window, secure.                                                 |
| `POST`   | `/auth/wallet/link`           | JWT    | Links the wallet of the signed message to the current user, with the `password` of a user who has one. Rate limited: 12/window, secure. |
| `GET`    | `/auth/wallet`                | Any    | Lists the wallets of the current user.                                                                                                  |
| `DELETE` | `/auth/wallet/:address`       | JWT    | Unlinks a wallet.                                                                                                                       |

- A wallet is a [connected account](#connected-accounts) of the `wallet` provider, its `providerAccountId`
  `eip155:<address>`, or `eip155:<chainId>:<address>` for a smart contract wallet.
- A wallet linked to no user is refused (`BLOCKCHAIN_WALLET_NOT_LINKED`) unless
  `blockchain.auth.registrationEnabled`, which registers a user with `AuthSource.Wallet`, no password and an unverified
  placeholder email address: `<address>@<domain>` (`blockchain.auth.emailDomain`, `wallet.invalid`),
  `<address>.<chainId>@<domain>` for a smart contract wallet, and with a `.<time in base 36>` suffix after the address
  when another user already has it. The `registrationData` callback of `createAuthService` receives
  `AuthSource.Wallet` as its source.
- The session has the `wallet` source (`currentAuthSource() === AuthSource.Wallet`), and the tokens are the ones of
  any sign-in: a user with a 2FA method gets the tokens of the `twoFactor` scope and
  [passes 2FA](#sign-in-flow-with-2fa), unless the `deviceToken` of a remembered device skips it.
- A message is accepted for the action its statement tells and its nonce was issued for, and only from the website it
  was signed for: a signature given to sign in never links the wallet, and with several `blockchain.auth.origins` a
  message signed for one is refused from another (`BLOCKCHAIN_SIGNATURE_INVALID`, the `reason` `statement` or
  `domain`).
- Linking a wallet asks a user who has a password to confirm it, as the first link of an OAuth2 account does
  ([connected accounts](#connected-accounts)): `POST /auth/wallet/link` takes it as `password`, and fails with
  `AUTH_PASSWORD_REQUIRED` without it and `AUTH_INVALID_CREDENTIALS` for a wrong one. A wallet signs the user in
  whatever their password becomes, so a session alone, which may be a stolen one, never adds one. A user without a
  password links with the session only.
- The last wallet of a user without a password and without an OAuth2 account is never unlinked
  (`BLOCKCHAIN_WALLET_REQUIRED`).
- Linking and unlinking a wallet take a JWT session only, which passed the 2FA of the user, never an API key or the
  basic authentication.
- `POST /auth/wallet/login` runs the [bot checks](#auth-routes-with-a-bot-check) of `/auth/login`: with
  `login` in the `authRoutes` of reCAPTCHA or Turnstile, it takes their token header, for the action `login`.
- A network of the `mock` driver signs in only in the `test`, `local` and `dev` environments, where its signatures,
  which anyone computes, are enough: the application does not start with one in `blockchain.auth.networks` elsewhere.

### Signing in a user verified by other means

`AuthService.signIn(authUserId, authSource, device?)` of `@appweaver/web` issues the tokens of a user whose identity
the caller verified itself, the way the wallet sign-in does after checking a signature. It takes the ID of the user
and loads them itself, with their 2FA methods, so no caller skips 2FA with a user object read without them. The tokens
are of the sign-in scope of the user, so 2FA is kept (skipped by the `deviceToken` of a remembered device in
`device`), and a user who does not exist or is disabled is refused with `AUTH_INVALID_CREDENTIALS`:

```ts
import { AuthSource } from '@appweaver/common';
import { inject } from '@appweaver/core';
import { AuthService } from '@appweaver/web';

const tokens = await inject(AuthService).signIn(userId, AuthSource.Wallet, {
  deviceToken,
  label: request.headers['user-agent']
});
```

Call it only after a proof a password would give: a signature over a nonce of the server used once, never an address
or an identifier the client merely sent.

---

## Authorization

### Role-based access control (RBAC)

Appweaver uses a role-permission model:

- **Roles** have a unique name and contain zero or more **permissions**
- **Users** are assigned zero or more roles
- Routes can require specific roles or permissions

### Route authorization

```ts
// Require any of these roles (OR logic)
create: {
  roles: ['Admin', 'Editor'];
}

// Require any of these permissions (OR logic)
update: {
  permissions: ['product:update', 'product:manage'];
}
```

### Authorization check order

On every authenticated request:

1. Verify user exists and is enabled
2. Verify the token was not issued before `logoutAt`
3. Verify JWT scope allows access to the URL
4. Verify the user has required roles (if configured)
5. Verify the user has required permissions (if configured)

### Helper functions

```ts
import { currentAuthUser } from '@appweaver/core';
import {
  hasRole,
  hasRoles,
  hasPermission,
  hasPermissions
} from '@appweaver/data';

const user = currentAuthUser()!; // in an authenticated request, null for an anonymous one

hasRole(user, 'Admin'); // boolean
hasRoles(user, ['Admin', 'Editor']); // OR: has at least one
hasRoles(user, ['Admin', 'Editor'], 'and'); // AND: has all

hasPermission(user, 'product:create'); // boolean
hasPermissions(user, ['product:create', 'product:update']); // OR
hasPermissions(user, ['product:create', 'product:update'], 'and'); // AND
```

### Request context helpers

```ts
import {
  currentAuthUser,
  currentAuthType,
  currentAuthSource
} from '@appweaver/core';

const user = currentAuthUser(); // Current authenticated user
const type = currentAuthType(); // 'jwt' | 'apiKey' | 'basic'
const source = currentAuthSource(); // AuthSource: 'password' | 'oauth2Google' | 'apiKey' | 'wallet' | etc.
```

---

## Multitenancy

Off by default. `tenancy.enabled` (`TENANCY_ENABLED=true`) turns on row-level multitenancy in one database: the
framework adds the `Tenant` model and a nullable `tenantId` column (indexed, a foreign key) to every model belonging
to a tenant, and `ResourceService` keeps every user inside the records of their own tenant. With the switch off none
of it exists: no model, no column, no check, and the `tenant` option of a model is ignored.

```json
{ "tenancy": { "enabled": true } }
```

After switching it on, run `weaver generate` and `weaver migration new <name>`: the migration creates the `Tenant`
table and the `tenantId` columns.

### Which models belong to a tenant

| Model                                          | Belongs to a tenant                                            |
| ---------------------------------------------- | -------------------------------------------------------------- |
| The auth model                                 | Yes, unless it sets `tenant: false`                            |
| Another model of the application               | Yes, unless it sets `tenant: false` (`tenancy.scopeByDefault`) |
| `AuditLog`, `AuditChange`                      | Yes                                                            |
| Every other model of the framework or a module | No, unless it or an `extendModel` sets `tenant: true`          |

```ts
// Shared by every tenant: a lookup table
export default createModel({
  name: 'Country',
  tenant: false,
  scalars: { name: { type: 'string' } }
});
```

With `tenancy.scopeByDefault` set to `false` (`TENANCY_SCOPE_BY_DEFAULT=false`) the default of the application models
is reversed: only the auth model and the models setting `tenant: true` belong to a tenant, every other one is shared.
It lets an existing project move its models to the tenants one by one, each with its own migration:

```ts
// tenancy.scopeByDefault: false
export default createModel({
  name: 'Invoice',
  tenant: true,
  scalars: { number: { type: 'string' } }
});
```

A model of the framework left shared (`File`, `ApiKey`, ...) is still guarded by its own policy (the owner of the
record), not by the tenant.

### What is enforced

The checks are part of `ResourceService`, applied with the policy of the model and not replaceable by one, on every
call running under the policies (a request, `runAs`):

- **Reads** (`find`, `query`, `aggregate`, export, relations, realtime events): only the records of the tenant of the
  user. A record of another tenant answers `RESOURCE_NOT_FOUND`, and connecting one as a relation
  `RESOURCE_INVALID_RELATION`.
- **Creates**: the record takes the tenant of the user, the records created inside it too. A `tenantId` in the data is
  ignored, and it is not part of the request body.
- **Updates and deletes**: only the records of the tenant, and the tenant of a record cannot be changed.
- **A user without a tenant** (`tenantId` `null`) and an anonymous request see no record of a tenant model and cannot
  create one (`RESOURCE_FORBIDDEN`). Models with `tenant: false` are not affected.
- **A user reading every tenant** ([`allTenantsAccess`](#users-of-every-tenant)) is the exception: no tenant restricts
  their reads, updates and deletes.
- **Calls skipping the policies** (seeders, jobs, `runAsSystem`, `withoutPolicies`) are not restricted: they read
  every tenant and name the tenant of a record themselves. A create of them inside the request of a user still takes
  the tenant of that user, unless it names another.

The read models of a tenant model include `tenantId`, so the auth user carries it (`currentAuthUser()?.tenantId`,
`currentTenantId()` of `@appweaver/core`) and `isTenantScoped('Post')` of `@appweaver/data` tells whether a model
belongs to a tenant. The routes of a tenant model cannot use the `shared` cache scope (`CONFIGURATION_INVALID`), the
`user` scope is fine. A custom route is not checked: one caching a response of its tenant in the `shared` scope names
the tenant in its key (`cache: { scope: 'shared', key: () => `report:${currentTenantId()}` }`), and, with
[`allTenantsAccess`](#users-of-every-tenant), keeps the response of every tenant apart
(`hasAllTenantsAccess() ? 'all' : currentTenantId()`).

### Naming the tenant

Only a call skipping the policies sets the tenant, with `tenantId` (in the generated `Create`, `Update` and `Replace`
types of a tenant model, never in the request body), `null` for none:

```ts
// A seeder, a job or a test
const acme = await injectService('Tenant').create({ name: 'Acme' });
await injectService('User').create({
  email: 'admin@acme.com',
  password,
  tenantId: acme.id
});

// Signing up creates the tenant of the new user: the sign-up is an anonymous request, which creates no tenant itself
export default createAuthService({
  modelName: 'User',
  registrationData: async (source, email, password) => {
    const tenant = await withoutPolicies(() =>
      injectService('Tenant').create({ name: email })
    );
    return { email, password, tenantId: tenant.id };
  }
});

// Moving a record to another tenant
await withoutPolicies(() =>
  injectService('User').update(user.id, { tenantId: acme.id })
);
```

A user moved to another tenant reads it from their next request on, with the tokens they have.

Inviting a user into the tenant of the caller is a custom route that, after its own role check, creates the user
with `withoutPolicies(() => users.create({ email, password }))`: the record takes the tenant of the caller.

### Users of every tenant

The operators and the support staff of the platform read every tenant with `allTenantsAccess` of `createAuthService`: the
names of the roles granting it (any of them), or a function deciding for the user of each call. Nobody has it by
default.

```ts
export default createAuthService({
  modelName: 'User',
  allTenantsAccess: ['SuperAdmin']
});

// Or a function, asked once per request (or `runAs`), inside it: only `true` grants the access
export default createAuthService({
  modelName: 'User',
  allTenantsAccess: (user) =>
    hasRole(user, 'Support') &&
    user.email.endsWith('@mycompany.com') &&
    currentAuthType() === AuthType.Jwt // not with an API key
});
```

The function is synchronous, a promise grants nothing, and it reads the request with `currentAuthType()`,
`currentAuthSource()`, `currentApiKey()` and `currentRequestScope()` (the `ip`) of `@appweaver/core`.
`hasAllTenantsAccess()` of `@appweaver/data` tells the answer for the current call.

| A user reading every tenant | Without the tenant header                                        | With `X-Tenant-Id: 5`       |
| --------------------------- | ---------------------------------------------------------------- | --------------------------- |
| Reads, exports, aggregates  | The records of every tenant                                      | The records of tenant 5     |
| Creates                     | In their own tenant, `RESOURCE_FORBIDDEN` without one            | In tenant 5                 |
| Updates and deletes         | Any record, which stays in its tenant                            | The records of tenant 5     |
| Relations of a write        | Connected and created in the tenant of the written record        | In tenant 5                 |
| `Tenant` records            | Every tenant, to choose one                                      | Tenant 5                    |
| Audit entries               | Reads them all; their own belong to their own tenant, or to none | Reads and writes those of 5 |
| Realtime events             | Of every tenant (a realtime connection acts in no tenant)        | -                           |

**Acting in a tenant** — the `X-Tenant-Id` header (`tenancy.headerName`) of an authenticated request names the tenant
the request acts in: from there on it is the request of a user of that tenant, so everything of [What is
enforced](#what-is-enforced) applies, `currentTenantId()` returns it, and the records it creates and the audit entries
it writes belong to it. Only a user reading every tenant names another tenant than their own, anyone else, an unknown
tenant or a value that is no id being refused with `AUTH_FORBIDDEN` (403). A public route without authentication
ignores the header. While acting in a tenant the user is none of its users, so a relation to their own user record is
refused there, i.e. creating an API key (send no header for it). The response cache of a user keeps the responses of
each tenant apart.

```bash
# Every company
curl -H "Authorization: Bearer $TOKEN" /api/employees
# As a user of company 5
curl -H "Authorization: Bearer $TOKEN" -H "X-Tenant-Id: 5" /api/employees
```

No request moves a record to another tenant, a user reading every tenant included: that stays with the seeders and
the application's own calls ([Naming the tenant](#naming-the-tenant)). In a job, `runAs(user, fn, { tenantId: 5 })`
or `runInTenant(5, fn)` of `@appweaver/core` act in a tenant the same way.

### The Tenant model

`Tenant` has a `name`, a service (`injectService('Tenant')`) and a policy letting a user read only their own tenant
and write none; it has no routes. Add fields with `extendModel('Tenant', { scalars: { plan: { type: 'string',
required: false } } })`, routes with `createRoutes({ modelName: 'Tenant', ... })`, and loosen the policy by replacing
it (`createPolicy({ modelName: 'Tenant', ... }, { override: true })`). A tenant with records cannot be deleted
(`DATABASE_FOREIGN_KEY_VIOLATION`): delete or move its records first. The audit entries of a deleted tenant are kept
without it.

### Enabling it on an existing project

The `tenantId` column is nullable, so the migration applies to tables with rows, and those rows belong to no tenant:
no user sees them until a SQL migration or a script assigns them (`UPDATE "Post" SET "tenantId" = ...`), the users
first. A user assigned by SQL while the application runs keeps reading as before until their cached auth user expires
(`security.cacheTtl`, 5 minutes); `injectService('User').update(id, { tenantId })` applies at once.

### Limits

- One database and one schema: the isolation is the `tenantId` filter of `ResourceService`. The Prisma client
  (`service.client`, `$queryRaw`) and custom SQL are not filtered: spread `tenantWhere('Post')` of `@appweaver/data`
  into their `where`, the tenant of the current user, no record for a user without one, and no condition for a call
  skipping the policies.
- The unique constraints stay global (one email signs in to one tenant). For a value unique per tenant declare
  `unique: [['tenantId', 'slug']]`.
- The tenant comes from the signed-in user, who belongs to one tenant: no subdomain selects it, and the tenant header
  only for a [user reading every tenant](#users-of-every-tenant).
- The file and series routes find their record under the same restrictions, so the files and points of a record
  follow its tenant. `FileService` and `TimeSeriesService` called directly check nothing, as before.

---

## Two-factor authentication (2FA)

When enabled, 2FA adds a second verification step to a sign-in, by a password or by OAuth2. A user enables any of
three methods, each one once:

| Method  | The code                                                                                          | Available with                                  |
| ------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `Email` | Sent by email (`emails/two-factor-code` template), to a verified email address                    | A mailer (`@appweaver/nodemailer`, or `json`)   |
| `Sms`   | Sent by SMS (`sms.twoFactorCode` translation), to a verified phone number                         | An SMS sender (`@appweaver/twilio`, or `json`)  |
| `Totp`  | Generated by an authenticator app (TOTP of RFC 6238, Google Authenticator, Authy, 1Password, ...) | `security.account.twoFactor.totp.encryptionKey` |

The methods of a user are ordered, the first one being their default, and the `TwoFactorMethodType` enum of
`@appweaver/common` names them. The auth user carries the confirmed ones as `authUser.twoFactorMethods`, i.e.
`['Totp', 'Email']`, loaded with the user by `AuthService`. They are stored in the `TwoFactorMethod` framework model,
linked to the auth model and deleted with it, and managed by the 2FA routes only, never by the resource routes.

### Configuration

```json
{
  "config": {
    "security": {
      "account": {
        "twoFactor": {
          "enabled": true,
          "forced": false,
          "forcedRoles": [],
          "gracePeriod": "7d",
          "challengeTtl": 300000,
          "methods": ["Email", "Sms", "Totp"],
          "defaultMethod": "Email",
          "codeLength": 6,
          "maxAttempts": 5,
          "totp": {
            "issuer": "My App",
            "encryptionKey": "${TOTP_ENCRYPTION_KEY}"
          }
        }
      }
    }
  }
}
```

- `enabled` - Enable 2FA, off by default: its routes, the `/auth/exchange-token` route and the `TwoFactorMethod` and
  `TwoFactorRecoveryCode` models exist only with it
- `forced` - Require 2FA of every user (or of the `forcedRoles`); see [forced 2FA](#forced-2fa) below
- `methods` - The methods users may enable, offered only with their service (see the table above)
- `maxAttempts` - Wrong codes of a challenge, revoked on the last one (`ACCOUNT_TWO_FACTOR_TOO_MANY_ATTEMPTS`)
- `totp.encryptionKey` - Encrypts the TOTP secrets in the database (AES-256-GCM); changing it makes the enabled TOTP
  methods unusable

A user with a method, or every user when 2FA is forced, is challenged on every sign-in. A user whose methods became
unavailable (i.e. the SMS sender was removed) is still challenged, so 2FA never turns off on its own, and their
challenge fails with `ACCOUNT_TWO_FACTOR_METHOD_UNAVAILABLE` until the method is available again.

### Forced 2FA

With `forced` (and `forcedRoles` for some roles only), a user without a method of their own:

- verifies with the `defaultMethod` when they have its verified channel: a verified email for `Email`, a verified phone
  for `Sms` (never `Totp`, which needs a setup), so no code is ever sent to an unverified address;
- otherwise must enrol: the sign-in answers the tokens of the `enroll` scope with `twoFactorEnroll: true`, which reach
  only the 2FA setup (`GET`/`POST /auth/account/two-factor/methods`, `/auth/account/two-factor/totp/setup`,
  `/auth/account/two-factor/totp/confirm`), the email and phone
  verification routes, `/auth/me` and `/auth/logout`, and are never refreshed into the `auth` scope (a refresh of a
  session whose user has to enrol now answers them too). Once a method is enabled, the client
  signs in again and passes the challenge;
- during the `gracePeriod` (a duration, from the creation of the account or `forcedSince`, the later) still signs in
  fully, the tokens telling the end of it in `enrollBy`.

The startup fails when the `defaultMethod` has no service (no mailer for `Email`, no SMS sender for `Sms`). An
administrator (`resetRoles`, `['Admin']`) resets the 2FA of a user who lost every method with
`DELETE /auth/account/two-factor/users/:id`. API keys stay outside 2FA, basic auth refuses a user with 2FA or to enrol, and
the MCP sign-in refuses a user to enrol.

### Sign-in flow with 2FA

```
1. POST /auth/login { username, password }            (or the OAuth2 sign-in, then POST /auth/exchange-token)
   -> 2FA required: tokens of the twoFactor scope, with the methods of the user { accessToken, ..., twoFactorMethods }
   -> 2FA not required: tokens of the auth scope (full access)

2. POST /auth/account/two-factor/challenge { method?, purpose? }      (with the token of the twoFactor scope)
   -> Without a method, the default one of the user (the first of twoFactorMethods), 'Recovery' for a recovery code
   -> email / sms: sends a code; totp: waits for the code of the authenticator app
   -> Returns { challengeId, expiresIn, method, destination, methods }
      (destination: the masked address or number, i.e. "+385*******67", null for totp)

3. POST /auth/account/two-factor/verify { challengeId, code }      (with the token of the twoFactor scope)
   -> A wrong code: ACCOUNT_TWO_FACTOR_CODE_INVALID with details.attemptsLeft
   -> Returns { token } (one-time authentication token)

4. POST /auth/exchange-token { token }
   -> Returns the tokens of the auth scope, keeping the source of the sign-in (i.e. oauth2Google)
```

Changing the password (`POST /auth/change-password`) returns the tokens of the `auth` scope, since the user passed 2FA
to call it. The refresh token of the tokens of the `twoFactor` scope keeps that scope and the expiration of the access token,
so `/auth/refresh` never turns them into the tokens of the `auth` scope without the challenge.

The challenge fails with `ACCOUNT_TWO_FACTOR_METHOD_UNAVAILABLE` for a method the application does not offer, and with
`ACCOUNT_TWO_FACTOR_METHOD_NOT_ENABLED` (`details.enabledMethods`) for one the user has not enabled. A challenge belongs to the
user it was sent to, and a TOTP code is accepted once, a later code of the same time step being rejected. The `purpose`
of a challenge (`authentication` by default) is the purpose of the one-time token it issues, so an application can
verify a sensitive action with 2FA and consume the token itself; the purposes of the framework's own tokens
(`emailVerification`, `passwordReset`, `phoneVerification`, `twoFactorVerification`) are rejected with `VALIDATION_FAILED`.

### Managing the methods

The routes below take the token of the auth scope. Each one answering with the methods returns
`{ enabled, available }`, the enabled methods of the user in their order and the ones they may enable.

```
GET    /auth/account/two-factor/methods                       -> { enabled: ['Totp'], available: ['Email', 'Sms', 'Totp'] }
POST   /auth/account/two-factor/methods { method: 'Email' }   -> enables Email (needs a verified email address) or Sms
                                                          (needs a verified phone number), as the last method
POST   /auth/account/two-factor/totp/setup                    -> { secret, otpauthUrl, expiresIn }, show otpauthUrl as a QR code
POST   /auth/account/two-factor/totp/confirm { code }         -> enables totp with a first code of the app, within setupTtl
PUT    /auth/account/two-factor/methods/order { methods }     -> every enabled method in the new order, the first is the default
DELETE /auth/account/two-factor/methods/:method { password }  -> disables a method, the password required when the user has one
```

`TwoFactorService` of `@appweaver/web` does the same in code: `availableMethods`, `listMethods`, `sendChallenge`,
`verifyChallenge`, `enableMethod`, `setupTotp`, `confirmTotp`, `orderMethods`, `disableMethod`,
`generateRecoveryCodes`, `resetTwoFactor` and `removeSmsMethod`.

### Recovery codes

Recovery codes stand in for the 2FA methods of a user who lost them, i.e. a lost phone. A user with a method generates
`recoveryCodes.count` codes (10 by default) of `recoveryCodes.length` characters (16 by default, at most 128), shown in
groups of four (`7G2K-QX9M-4TZB-8HRW`, Crockford Base32 without `I`, `L`, `O` and `U`):

```
POST /auth/account/two-factor/recovery-codes { password }   -> { codes: [...], generatedAt }, shown only this once
```

The password is required when the user has one, and a new set replaces the previous one. Only the SHA-256 of each code
is stored, in the `TwoFactorRecoveryCode` framework model, since the randomness of a code makes a slow hash pointless.
A code signs the user in once, by the challenge of the `Recovery` method, which sends nothing:

```
1. POST /auth/account/two-factor/challenge { method: 'Recovery' }       (with the token of the twoFactor scope)
2. POST /auth/account/two-factor/verify { challengeId, code: '7g2k qx9m 4tzb 8hrw' }   (case, spaces and hyphens ignored)
3. POST /auth/exchange-token { token }
```

A used code is never accepted again, also by a concurrent verification, and a wrong one counts against the
`maxAttempts` of the challenge. The user is emailed about every used code (`emails/recovery-code-used`), unless
`recoveryCodes.notifyOnUse` is off, and a failing email never fails the sign-in. `Recovery` is a challenge method only,
never one of the enabled methods, so it is not ordered and never the default; a challenge for it fails with
`ACCOUNT_TWO_FACTOR_METHOD_NOT_ENABLED` without an unused code. Disabling the last method deletes the codes, and
`TwoFactorService.resetTwoFactor(authUserId)` removes every method and code of a user, i.e. for an administrator helping
a user who lost them all.

### Remembered devices

With `security.account.twoFactor.rememberDevice.enabled` (off by default), a user who passed 2FA on a device may skip
it there on the next sign-ins. The verification asks for it, and the exchange answers a device token the client keeps
(i.e. in its secure storage) and sends with every sign-in:

```
1. POST /auth/account/two-factor/verify { challengeId, code, rememberDevice: true }   -> { token }
2. POST /auth/exchange-token { token }          -> { accessToken, ..., deviceToken, deviceTokenExpiresIn }
3. POST /auth/login { username, password, deviceToken }   -> tokens of the auth scope, and a new deviceToken
```

A valid token of that user skips the challenge of `POST /auth/login` and of the exchange of an OAuth2 sign-in
(`POST /auth/exchange-token { token, deviceToken }`), answering the tokens of the `auth` scope. With `rotate` (the
default) a new device token replaces the one sent, so a stolen copy stops working once the device signs in again; the
client stores the last one. The new token keeps the expiration of the device (`deviceTokenExpiresIn` is what is left of
it), so rotating never extends the trust, and of concurrent sign-ins with the same token only one replaces it. An unknown, expired or foreign token is ignored: the sign-in asks for 2FA as usual.

| Key                         | Default | Meaning                                                    |
| --------------------------- | ------- | ---------------------------------------------------------- |
| `rememberDevice.enabled`    | `false` | Issue and accept the device tokens                         |
| `rememberDevice.ttl`        | `30d`   | How long a device stays trusted                            |
| `rememberDevice.maxDevices` | `10`    | The most devices of a user, the oldest forgotten beyond it |
| `rememberDevice.rotate`     | `true`  | Replace the token on every sign-in it skips 2FA for        |

Only the SHA-256 of a token is stored, in the `TrustedDevice` framework model (with the 2FA models, kept by
`database.keepTables: ['TwoFactorMethod']`), with the user agent of the sign-in as its label. A logout keeps the
devices trusted; every device of a user is forgotten when the password is changed (`POST /auth/change-password`) or
reset, a 2FA method is enabled or disabled, the 2FA of the user is reset, or the user is disabled. A password changed
through the resource routes of the auth model leaves them: call `TrustedDeviceService.forgetAll` in the hook doing it. The
device is identified by its token alone, never fingerprinted. A remembered device never skips the enrolment of a forced
user, basic auth still refuses 2FA users, and the [authentication pages](#authentication-pages) keep asking for the
code. The user lists and
forgets their devices:

```
GET    /auth/account/two-factor/devices        -> { devices: [{ id, label, createdAt, lastUsedAt, expiresAt }] }
DELETE /auth/account/two-factor/devices/:id    -> 204, 404 for a device of someone else
DELETE /auth/account/two-factor/devices        -> 204
```

`TrustedDeviceService` (`trust`, `use`, `list`, `forget`, `forgetAll`) does the same in code.

### Phone verification

The SMS method needs a verified phone number (`phone`, `verifiedPhone` of the auth model, never accepted by the
resource routes):

```
1. POST /auth/account/send-verify-phone { phone: '+385911234567' }   -> { challengeId, expiresIn }, a code by SMS
   POST /auth/account/send-verify-phone {}                          -> the same, to the number of the user
2. POST /auth/account/verify-phone { challengeId, code }          -> { message }, the number is verified
```

The number is in the E.164 format. Without one, the code goes to the `phone` of the user (i.e. stored by the
sign-up code of the application), and without that the request fails with `ACCOUNT_PHONE_NOT_SET`. A new number
replaces the current one only once verified. Verifying another number than the current one removes the `Sms` method of
the user, enabled again for the new number. The routes are registered only with an SMS sender
([sms.md](./sms.md#account-messages)), and
`AccountService` answers `ACCOUNT_FEATURE_UNAVAILABLE` without one. `AccountService.sendPhoneVerification` and
`AccountService.verifyPhone` do the same in code.

### 2FA routes

| Method   | Path                                       | Auth             | Rate limit | Description                                        |
| -------- | ------------------------------------------ | ---------------- | ---------- | -------------------------------------------------- |
| `POST`   | `/auth/account/two-factor/challenge`       | JWT (twoFactor)  | 10/15min   | Send a 2FA challenge by a method.                  |
| `POST`   | `/auth/account/two-factor/verify`          | JWT (twoFactor)  | 12/window  | Verify a code, returns the OTT for token exchange. |
| `GET`    | `/auth/account/two-factor/methods`         | JWT (auth scope) | -          | List the enabled and the available methods.        |
| `POST`   | `/auth/account/two-factor/methods`         | JWT (auth scope) | -          | Enable the email or SMS method.                    |
| `PUT`    | `/auth/account/two-factor/methods/order`   | JWT (auth scope) | -          | Order the methods, the first is the default.       |
| `DELETE` | `/auth/account/two-factor/methods/:method` | JWT (auth scope) | 12/window  | Disable a method, with the password.               |
| `POST`   | `/auth/account/two-factor/totp/setup`      | JWT (auth scope) | -          | Start the setup of an authenticator app.           |
| `POST`   | `/auth/account/two-factor/totp/confirm`    | JWT (auth scope) | 12/window  | Confirm the setup with a first code.               |
| `POST`   | `/auth/account/two-factor/recovery-codes`  | JWT (auth scope) | 12/window  | Generate the recovery codes, with the password.    |
| `GET`    | `/auth/account/two-factor/devices`         | JWT (auth scope) | -          | List the trusted devices.                          |
| `DELETE` | `/auth/account/two-factor/devices/:id`     | JWT (auth scope) | -          | Forget a trusted device.                           |
| `DELETE` | `/auth/account/two-factor/devices`         | JWT (auth scope) | -          | Forget every trusted device.                       |
| `DELETE` | `/auth/account/two-factor/users/:id`       | JWT (resetRoles) | -          | Reset the 2FA of a user who lost every method.     |
| `POST`   | `/auth/account/send-verify-phone`          | JWT (auth scope) | 5/15min    | Send a phone verification code by SMS.             |
| `POST`   | `/auth/account/verify-phone`               | JWT (auth scope) | 12/window  | Verify the phone number.                           |

The 2FA routes are registered only with `security.account.twoFactor.enabled`, the TOTP setup only with the `Totp` method
available (its `encryptionKey` set), the recovery codes only with `recoveryCodes.enabled`, and the devices only with
`rememberDevice.enabled`. The phone verification
routes need an SMS sender, whether 2FA is enabled or not.

---

## reCAPTCHA

Appweaver integrates Google reCAPTCHA v3 for bot protection on sensitive endpoints.

### Configuration

```json
{
  "config": {
    "security": {
      "recaptcha": {
        "enabled": true,
        "secret": "your-recaptcha-secret-key",
        "siteKey": "your-recaptcha-site-key",
        "headerName": "x-recaptcha-token",
        "minScore": 0.4
      }
    }
  }
}
```

### How it works

1. Client gets a reCAPTCHA token from the Google reCAPTCHA v3 widget
2. Client includes the token in the request header: `x-recaptcha-token: <token>`
3. Server sends the token to Google's verification API along with the secret key and client IP
4. Server validates:
   - `success` flag is `true`
   - `action` matches the expected action (if configured on the route)
   - `score` is at or above `SECURITY_RECAPTCHA_MIN_SCORE`

### Using reCAPTCHA on custom routes

```ts
registerRoute(
  async (router) => {
    router.post('/contact', { handler: contactHandler });
  },
  { recaptcha: true, recaptchaAction: 'contact_form', public: true }
);
```

On resource routes:

```ts
createRoutes({
  modelName: 'Comment',
  create: { recaptcha: true, recaptchaAction: 'create_comment' }
});
```

### Routes with reCAPTCHA by default

- `POST /auth/account/send-reset-password` (action: `send-reset-password`)
- `POST /auth/account/reset-password` (action: `reset-password`)

### Auth routes with a bot check

The login, the token refresh and the password change require a token only once opted in, each by its name in the
`authRoutes` of `security.recaptcha` or `security.turnstile` while that one is enabled, for the action of its name in
kebab-case: `login`, `refresh` and `change-password`. The route then documents the header and the `RECAPTCHA_*` or
`TURNSTILE_*` errors in its OpenAPI schema, and the login counts the attempt before verifying the token.

```json
{
  "security": {
    "recaptcha": {
      "enabled": true,
      "secret": "...",
      "authRoutes": ["login", "changePassword"]
    },
    "turnstile": {
      "enabled": true,
      "secret": "...",
      "authRoutes": ["login"]
    }
  }
}
```

The client passes the token with the request options, i.e. `client.auth.login(credentials, { headers:
{ 'x-recaptcha-token': token } })`, and calls `refresh` with a new token each time. While the login requires a bot
check, the password form of the MCP sign-in is left out, since its page cannot run the widget.
`authRouteCaptcha(route)` of `@appweaver/web` returns the checks a route requires.

---

## Cloudflare Turnstile

Works like reCAPTCHA, with its own config, route options, header, and `TURNSTILE_*` error codes, so both can run side
by side.

```json
{
  "config": {
    "security": {
      "turnstile": {
        "enabled": true,
        "secret": "your-turnstile-secret-key",
        "siteKey": "your-turnstile-site-key"
      }
    }
  }
}
```

The client sends the widget token in the `x-turnstile-token` header, and the server verifies it with Cloudflare's
`siteverify` API. Enable it per route with `turnstile: true` or `turnstileAction` (also checks the widget's
`data-action`):

```ts
registerRoute(handler, { turnstileAction: 'contact_form', public: true });
createRoutes({ modelName: 'Comment', create: { turnstile: true } });
```

A rejected token fails with `TURNSTILE_INVALID` (Cloudflare `error-codes` in `details.errorCodes`), and a bad secret
or unreachable API with `TURNSTILE_UNAVAILABLE`. The password reset routes also verify it while Turnstile is enabled,
and the auth routes of its `authRoutes` (see [above](#auth-routes-with-a-bot-check)). The `siteKey` of either check is
needed only by the forms of the [authentication pages](#authentication-pages), which render its widget.

---

## Account management

The email verification and password reset routes are registered only with a mailer (`@appweaver/nodemailer`, or the
`json` one) and their `enabled` config, so an application without one offers neither in its API. Their emails are
described in [mailer.md](./mailer.md#account-emails).

### Email verification

| Method | Path                                  | Auth   | Description                                                                                                                      |
| ------ | ------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/auth/account/send-verify-email`     | JWT    | Send verification email. Takes `redirectToUrl` and optional `verificationType` (`'auto'` or `'manual'`). Rate limited: 10/15min. |
| `POST` | `/auth/account/verify-email`          | Public | Verify email with token from body. Rate limited: 12/window.                                                                      |
| `GET`  | `/auth/account/verify-email-redirect` | Public | Auto-verify and redirect. Token from query param. Redirects to `{redirectToUrl}?status=ok\|error&message=...`.                   |

**Verification types:**

- `auto` (default) – Generates a link that auto-verifies on click and redirects with a status query parameter
- `manual` - Generates a link where the client must POST the token to the verified endpoint

A token verifies only the address it was sent to: once the user changed their email, it fails with `401`
`AUTH_INVALID_TOKEN` (`status=error` for the redirect), so a new verification is sent to the new address. See
[Changing the email or the phone](#changing-the-email-or-the-phone) for everything such a change dismisses.

With the [authentication pages](#authentication-pages) the `redirectToUrl` of an `auto` verification is optional:
without it the link ends on a page of the application telling whether the address was verified. Otherwise, and for a
`manual` verification, a request without it fails with `400` `AUTH_INVALID_REDIRECT_URL`.

### Password reset

| Method | Path                                | Auth   | Bot check | Description                                                                           |
| ------ | ----------------------------------- | ------ | --------- | ------------------------------------------------------------------------------------- |
| `POST` | `/auth/account/send-reset-password` | Public | Yes       | Send password reset email. Takes `email` and `redirectToUrl`. Rate limited: 10/15min. |
| `POST` | `/auth/account/reset-password`      | Public | Yes       | Reset password with token and new password. Rate limited: 12/window.                  |

The bot check is every enabled one of reCAPTCHA and Turnstile.

**Reset flow:**

1. User requests reset: `POST /auth/account/send-reset-password { email, redirectToUrl }`
2. Server generates OTT, emails a link: `{redirectToUrl}?token={ott}`. While the
   [authentication pages](#authentication-pages) serve the password reset, the `redirectToUrl` is optional, the link
   then leading to their `/auth/reset-password` page, which does the next steps itself. The response is the same `200` when no enabled
   user with a password has that email, and nothing is sent, so the route does not reveal which addresses have an
   account. Only a redirect URL to a host that is not allowed is rejected (`400`).
3. User clicks a link, enters a new password
4. Client sends: `POST /auth/account/reset-password { token, newPassword }`
5. Server validates password complexity, updates hash, sets `logoutAt` (invalidates all sessions)

A reset link works only while the password is the one it was sent for: once the password changed, by another reset
link or `change-password`, every link sent before fails with `401` `AUTH_INVALID_TOKEN`. So does a link sent to an
address the user changed since.

---

## Authentication pages

Opt-in with `security.pages.enabled`: the application serves the pages signing its users in, so a web or mobile client
redirects to them instead of building its own forms, like with a hosted identity provider. The same pages sign in the
users of the MCP clients ([mcp.md](./mcp.md#oauth-sign-in-of-the-mcp-clients)), which need no `security.pages`.

| Method        | Path                     | Description                                                                              |
| ------------- | ------------------------ | ---------------------------------------------------------------------------------------- |
| `GET`         | `/auth/sign-in`          | The sign-in page. Takes `redirectToUrl`, and optionally `codeChallenge` and `locale`.    |
| `POST`        | `/auth/sign-in`          | The forms: the email and password, the password of an account to link, the 2FA code.     |
| `GET`         | `/auth/sign-in/callback` | Where an OAuth2 provider of the page sends the user back.                                |
| `GET`, `POST` | `/auth/forgot-password`  | Asks for the email address and sends the reset link, answering the same for any address. |
| `GET`, `POST` | `/auth/reset-password`   | Sets a new password with the `token` of the link, which the page keeps out of its HTML.  |

```json
{
  "config": {
    "security": {
      "pages": {
        "enabled": true
      }
    }
  }
}
```

**Sign-in flow:**

1. The client redirects the browser to `/auth/sign-in?redirectToUrl=<its URL>&codeChallenge=<challenge>`, the
   challenge being the base64url SHA-256 of a random `codeVerifier` it keeps (RFC 7636). The `redirectToUrl` is checked
   like the one of the OAuth2 login ([Redirect URL validation](#redirect-url-validation)). `&locale=<locale>` shows
   the pages in the language of the client rather than of the browser.
2. The page offers a link per enabled OAuth2 provider (`security.pages.providers` picks them), signing in through
   `/auth/login/<provider>` like the API, and the email and password form (`security.pages.passwordEnabled`), counted
   with the logins of the API by `checkLoginRateLimit`. A user of a provider whose email is the one of an existing
   account confirms its password, and a user with 2FA enters the code, sends a new one or switches the method.
3. The browser is redirected to `{redirectToUrl}?token={ott}`, and the client exchanges the token with
   `POST /auth/exchange-token { token, codeVerifier }` for the access and refresh tokens. A token issued for a
   challenge is exchanged only with its verifier (`401` `AUTH_INVALID_TOKEN` otherwise), so a token read from the URL
   is of no use to anyone else. A browser client always sends the challenge.

```ts
// The client: start the sign-in
const codeVerifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
const codeChallenge = base64url(
  await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier))
);
sessionStorage.setItem('codeVerifier', codeVerifier);
location.href = `${api}/auth/sign-in?${new URLSearchParams({ redirectToUrl: `${location.origin}/signed-in`, codeChallenge })}`;

// The client, on /signed-in: exchange the token
const { accessToken, refreshToken } = await post(`${api}/auth/exchange-token`, {
  token: new URLSearchParams(location.search).get('token'),
  codeVerifier: sessionStorage.getItem('codeVerifier')
});
```

The pages keep no session of their own: every sign-in ends with the tokens of the API, refreshed and revoked like
the ones of `POST /auth/login`. A user forced to enrol 2FA gets the tokens of the `enroll` scope, and enrols with the
client ([Forced 2FA](#forced-2fa)). A remembered device is not used on the pages, which always ask for the code.

**What protects the pages:**

- **Forms bound to the browser**: each form carries a single-use `state` (10 minutes, `security.oauth2.stateTtl`),
  valid only with the `HttpOnly`, `SameSite=Lax` cookie of the browser the page was sent to (`__Host-auth-page` on an
  HTTPS `app.hostname`), and a `POST` another site sends (`Sec-Fetch-Site: cross-site`) is refused. A used, expired or
  foreign state shows the error page (`400`), and the return from an OAuth2 provider is bound to the same cookie, so
  a sign-in started in one browser cannot be finished in another (login CSRF).
- **Headers**: never cached (`Cache-Control: no-store`), never framed (`X-Frame-Options: DENY`,
  `frame-ancestors 'none'`), `Referrer-Policy: no-referrer`, and a `Content-Security-Policy` allowing only the styles,
  images and fonts of the application, and the scripts of its bot checks by a nonce.
  `security.pages.contentSecurityPolicy` replaces it, `{nonce}` being the nonce.
- **Bot checks**: a form of a route requiring reCAPTCHA or Turnstile (the login of their `authRoutes`, the password
  reset) renders the widget with the `siteKey` of the check, and its token is verified like the header of the API. A
  form whose check has no site key is left out with a warning: the password form, or the password reset pages.
- **Rate limits**: `POST /auth/sign-in` and `POST /auth/forgot-password` have a secure rate limit, failing with `503`
  while its store fails. `POST /auth/reset-password` has a plain one, as the API route it stands for: it takes the
  single-use token of the link, which cannot be guessed.
- **No enumeration**: a wrong email or password shows the same error, and the reset page answers the same for any
  address.
- **Audit log**: the page routes are recorded like the auth routes (`auth.sign-in`, `auth.forgot-password`,
  `auth.reset-password`), their `password`, `confirmPassword`, `code` and `token` values redacted.

The password reset pages are served with `security.account.resetPasswordEnabled` and a mailer. The sign-in page links
to them, a reset email sent without a `redirectToUrl` leads to them, and so does the link of a verification email
sent without one, which ends on a page telling the result.

### Customizing the pages

Each page renders the `auth/<page>.html` template of the template engine when the application has one
([templates.md](./templates.md#authentication-pages)), otherwise a plain HTML page, in the locale of
`Accept-Language`. The texts are the `auth.*` translations, defined in English by the framework and overridden by
`locales/<locale>.json`, the provider names included (`auth.signIn.providers.google`, a provider without one shown by
its name). A project with the `web` and `templates` modules starts with the six templates and their
`layouts/page.html` layout.

The pages are localized like every template ([templates.md](./templates.md#localization)): the locale is the
`locale` query of the page (`/auth/sign-in?redirectToUrl=...&locale=de`), otherwise the first language of
`Accept-Language`, resolved along the fallbacks (`de-AT`, `de`, then `locale.default`). The templates read it as
`@locale`, and a whole page can have a variant of its own (`auth/sign-in.de.html.hbs`). A client showing its own
language picker passes `locale`: every page takes it (`/auth/forgot-password?locale=de` too), a value that is no locale
tag is ignored, and the links and the `action` of the forms keep it, so every step of a sign-in stays in it. The emails
the pages send, the 2FA code and the reset link, are in the same locale, and so is the page of the reset link.

| Page              | Data                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `sign-in`         | `message`, `providers` (`{ name, label, url }`), `error`, and with the password form `action`, `state`, `captcha`, `forgotPasswordUrl` |
| `password`        | `action`, `state`, `error`                                                                                                             |
| `two-factor`      | `action`, `state`, `error`, `hint`, `methods` (`{ value, label, selected }`)                                                           |
| `forgot-password` | `action`, `state`, `captcha`, `error`                                                                                                  |
| `reset-password`  | `action`, `state`, `captcha`, `error`                                                                                                  |
| `message`         | `title`, `message` or `error`: an error, a sent reset link, a changed password, a verified email                                       |

A form posts its `state` to its `action`, with `username` and `password` (the sign-in), `password` (an account to
link), `code`, `method` and `action` of `verify` or `resend` (2FA), `email` (the forgotten password), or `password` and
`confirmPassword` (the reset). `captcha` is the HTML of the bot checks, written inside the form unescaped (`{{{captcha}}}`); a
script of a template itself needs a `security.pages.contentSecurityPolicy` allowing it.

### Signing in with the pages from a module

The pages are a flow registry: `registerSignInFlow` of `@appweaver/web` names what happens with a signed-in user, and
`startSignIn` sends its sign-in page. The MCP authorization server is one flow, the redirect of `security.pages`
another.

```ts
import {
  registerSignInFlow,
  registerSignInRoutes,
  startSignIn
} from '@appweaver/web';

registerSignInFlow<{ device: string }>({
  name: 'device',
  password: true,
  // The user signed in: `authUserId`, `authSource`, `scope`, `twoFactorVerified`
  complete: (request, reply, data, result) =>
    reply.redirect(`/devices/${data.device}/linked`),
  deny: (request, reply, data, reason) =>
    reply.redirect(`/devices/${data.device}/refused`)
});
registerSignInRoutes(server);
server.get('/devices/:device/link', (request, reply) =>
  startSignIn(request, reply, 'device', {
    device: (request.params as { device: string }).device
  })
);
```

`sendAuthPage(reply, page, data, options)` sends a page with the headers above, i.e. a `message` page of a custom
route, and `createPageClient` of `@appweaver/testing` drives the pages in a test, keeping their cookie.

---

## One-time tokens (OTT)

One-time tokens are used internally for various verification flows. They are single-use, purpose-bound, and
time-limited.

### Purposes

| Purpose                 | TTL config                                          | Used for                                               |
| ----------------------- | --------------------------------------------------- | ------------------------------------------------------ |
| `Authentication`        | `SECURITY_EXCHANGE_TOKEN_TTL` (120s)                | OAuth2 token exchange, 2FA completion                  |
| `EmailVerification`     | `SECURITY_ACCOUNT_VERIFY_EMAIL_TOKEN_TTL` (2h)      | Email verification links                               |
| `PasswordReset`         | `SECURITY_ACCOUNT_RESET_PASSWORD_TOKEN_TTL` (30min) | Password reset links                                   |
| `TwoFactorVerification` | `SECURITY_ACCOUNT_TWO_FACTOR_CHALLENGE_TTL` (5min)  | 2FA challenges                                         |
| `PhoneVerification`     | `SECURITY_ACCOUNT_VERIFY_PHONE_CODE_TTL` (10min)    | Phone verification codes                               |
| `OAuth2State`           | `SECURITY_OAUTH2_STATE_TTL` (10min)                 | CSRF protection in OAuth2 flow                         |
| `SignInRequest`         | `SECURITY_OAUTH2_STATE_TTL` (10min)                 | A sign-in of the pages waiting for its OAuth2 provider |
| `AuthPageForm`          | `SECURITY_OAUTH2_STATE_TTL` (10min)                 | The single-use state of a form of the pages            |
| `WalletSignIn`          | `BLOCKCHAIN_AUTH_NONCE_TTL` (5min)                  | Nonces of the wallet sign-in (`@appweaver/blockchain`) |

### Storage

OTTs are stored in the security store set by `SECURITY_STORE_PROVIDER`. Only a hash of each token is stored.

- **`database`** (selected by `auto`): stores the tokens in the `OneTimeToken` model, which is added to the schema only
  while this store is configured (`auto` or `database`, or `database.keepTables` lists `OneTimeToken`) and the
  application has an auth model. The model has no routes.
- **`memory`** (selected by name only): stores the tokens with a TTL in the `Memory` provider, as Redis keys with
  `MEMORY_PROVIDER=redis`, so the one-time token flows (OAuth2 login, 2FA, email verification, password reset) fail
  while Redis is unavailable. With the in-process memory the tokens are lost on a restart and not shared by the
  instances.

Switching the store adds or removes the `OneTimeToken` model, so run `weaver generate` and create a migration
afterwards.

Both stores behave the same way:

- A token is consumed by its first successful use. Of concurrent uses of the same token only one succeeds, the others
  are rejected with `401`.
- A token failing the content validation is kept, so it can be used again until it expires, unless the validation
  replaces its data or revokes it (`TokenValidationResult`): a wrong 2FA or phone verification code counts against
  the `SECURITY_ACCOUNT_TWO_FACTOR_MAX_ATTEMPTS` of its challenge, and the last one revokes it.
- Expired tokens are rejected. The database store deletes them whenever a new token is created, the memory expires them
  on its own.

---

## Auth user model

The security module automatically adds the following fields to the user model. `verifiedEmail`, `phone` and
`verifiedPhone` are never accepted as input of the resource routes:

| Field           | Type             | Default | Description                                                         |
| --------------- | ---------------- | ------- | ------------------------------------------------------------------- |
| `email`         | string (unique)  | -       | User's email address.                                               |
| `passwordHash`  | string? (hidden) | -       | Argon2id password hash (never exposed in API).                      |
| `verifiedEmail` | boolean          | `false` | Whether the user's email is verified. Reset by an email change.     |
| `phone`         | string?          | -       | The phone number (E.164), set by the phone verification or the app. |
| `verifiedPhone` | boolean          | `false` | Whether the phone number is verified. Reset by a phone change.      |
| `enabled`       | boolean          | `true`  | Whether the account is active.                                      |
| `logoutAt`      | dateTime?        | -       | Timestamp used to invalidate tokens issued before this time.        |

### Changing the email or the phone

An update changing the `email` (other than in letter case) or the `phone` of a user through the service of
`createAuthService` (the resource routes, `AuthService.updateAuthUser`, the code of the application) dismisses what
was proven for, sent to or linked by the previous one, so none of it carries over to the new one:

| Dismissed                                | `email` change                                                | `phone` change                              |
| ---------------------------------------- | ------------------------------------------------------------- | ------------------------------------------- |
| Verification                             | `verifiedEmail` set to `false`                                | `verifiedPhone` set to `false`              |
| Sessions                                 | `logoutAt` set, every access and refresh token is rejected    | Kept                                        |
| 2FA method                               | `Email` removed                                               | `Sms` removed                               |
| Trusted devices                          | Forgotten                                                     | Forgotten                                   |
| Recovery codes                           | Removed with the last 2FA method                              | Removed with the last 2FA method            |
| OAuth2 provider accounts                 | Unlinked (the wallets are kept, an address never linked them) | Kept                                        |
| Verification links and codes             | The email verification links sent to the previous address     | The phone verification codes sent before it |
| Password reset links                     | The ones sent to the previous address                         | Kept                                        |
| 2FA challenges                           | The codes emailed to the previous address                     | The codes texted to the previous number     |
| Exchange tokens (`/auth/exchange-token`) | The ones issued before the change, i.e. by an OAuth2 callback | Kept                                        |

A dismissed link, code or token fails with `401` `AUTH_INVALID_TOKEN`. The verification and the logout are written
with the change itself, unless the update sets `verifiedEmail`, `verifiedPhone` or `logoutAt` on its own (the code of
the application, the routes never accept them, i.e. the phone verification storing a number it just verified). The
rest is removed right after the update, by its `afterUpdate` hook, before a configured `afterUpdate` runs. The TOTP
method, the API keys and the password are kept. A user who signs in only with an OAuth2 provider signs in again with a
provider account of the new address, which links it.

Only the updates of the service are covered: a write of `service.client`, a raw query or the database itself changes
the address or the number alone.

`onAuthIdentifierChange` of `@appweaver/data` registers a listener called after the removals, which the update waits
for, i.e. to tell the previous address about the change:

```ts
import { onAuthIdentifierChange } from '@appweaver/data';

onAuthIdentifierChange(async ({ authUser, previous, email, phone }) => {
  if (email) {
    await notifyEmailChanged(previous.email, authUser.email);
  }
});
```

A model declaring `email` overrides only its `hidden`, `redact` (its values kept out of the audit log), `example`,
`minLength`, `maxLength` and `pattern` (i.e. the addresses of a company domain), so it stays a required unique address in the email format, the one the sign-in, the
password reset and the OAuth2 accounts look the user up by. A model declaring `phone` overrides only its `unique`,
`hidden`, `redact` and `example`, so it stays an optional E.164 number the routes never write, the one the SMS 2FA and the phone
verification rely on. Any other field of the table replaces a declared one of the same name, so a contact phone the
users edit themselves is a field of another name.

```ts
export default createAuthModel({
  name: 'User',
  scalars: {
    email: { type: 'string', example: 'user@example.com' },
    phone: { type: 'string', unique: true, example: '+15035550123' }
  }
});
```

**Relations:**

| Relation                 | Type                    | Description                                                                      |
| ------------------------ | ----------------------- | -------------------------------------------------------------------------------- |
| `roles`                  | Role[]                  | Assigned roles with nested permissions (always included in output).              |
| `apiKeys`                | ApiKey[]                | User's API keys (if API key auth is enabled).                                    |
| `twoFactorMethods`       | TwoFactorMethod[]       | The 2FA methods (if 2FA is enabled), managed by the 2FA routes, never in output. |
| `twoFactorRecoveryCodes` | TwoFactorRecoveryCode[] | The hashes of the recovery codes (if 2FA is enabled), never in output.           |

---

## Password handling

### Hashing

Passwords are hashed with the native Argon2id function of Node.js (24.7+) and Bun (`node:crypto`), so hashing needs no
native dependency. A hash has the standard PHC string form `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<key>`, with a random
16-byte salt and a 32-byte key (both unpadded base64): `m` is the memory in KiB, `t` the number of passes, and `p` the
parallelism, the OWASP minimum. Other Argon2 libraries (e.g. `argon2` on npm, `argon2-cffi` in Python) read and verify
these hashes. Every hash keeps its own parameters, so raising them for new hashes leaves the existing ones valid, and a
successful login replaces a hash made with outdated parameters. Use `hashPassword` and `checkPassword` from
`@appweaver/data` to hash and verify passwords in seeders and custom flows, and `needsRehash` to tell whether a hash
uses outdated parameters.

### Complexity validation

Password validation is configurable via `SECURITY_PASSWORD_*` properties:

- Minimum length (default: 8)
- Maximum length (default: 100)
- Require an uppercase letter (default: true)
- Require a lowercase letter (default: true)
- Require a digit (default: true)
- Require special character (default: true)

NIST SP 800-63B-4 recommends 15 characters when the password is the only factor and 8 with a second one (2FA).

### Password checks

`registerPasswordCheck` of `@appweaver/data` adds a check every new password (a sign-up, a change, a reset) passes
after its complexity, i.e. against the breached passwords of Have I Been Pwned. A reason it returns rejects the password
with `AUTH_PASSWORD_WEAK`, the reason as its message:

```ts
import { createHash } from 'node:crypto';
import { registerPasswordCheck } from '@appweaver/data';

registerPasswordCheck(async (password) => {
  const hash = createHash('sha1').update(password).digest('hex').toUpperCase();
  const response = await fetch(
    `https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`
  );
  const breached = (await response.text()).includes(`${hash.slice(5)}:`);
  return breached ? 'The password appeared in a data breach' : undefined;
});
```

`validatePassword` runs the complexity and the checks, for a flow of the application setting a password itself.

### Token invalidation on password change

Both `change-password` and `reset-password` set `logoutAt` to the current timestamp, which invalidates all existing JWT
tokens across all devices. The `change-password` endpoint returns new tokens so the current session stays active.

---

## Rate limiting on security routes

| Endpoint                                          | Limit             |
| ------------------------------------------------- | ----------------- |
| `POST /auth/login`                                | 12 per window     |
| `POST /auth/refresh`                              | 12 per window     |
| `POST /auth/change-password`                      | 12 per window     |
| `POST /auth/exchange-token`                       | 12 per window     |
| `POST /auth/sign-in`                              | 12 per window     |
| `POST /auth/forgot-password`                      | 10 per 15 minutes |
| `POST /auth/reset-password`                       | 12 per window     |
| `POST /auth/wallet/challenge`                     | 30 per window     |
| `POST /auth/wallet/login`                         | 12 per window     |
| `POST /auth/wallet/link/challenge`                | 30 per window     |
| `POST /auth/wallet/link`                          | 12 per window     |
| `POST /auth/account/send-verify-email`            | 10 per 15 minutes |
| `POST /auth/account/verify-email`                 | 12 per window     |
| `POST /auth/account/send-reset-password`          | 10 per 15 minutes |
| `POST /auth/account/reset-password`               | 12 per window     |
| `POST /auth/account/send-verify-phone`            | 5 per 15 minutes  |
| `POST /auth/account/verify-phone`                 | 12 per window     |
| `POST /auth/account/two-factor/challenge`         | 10 per 15 minutes |
| `POST /auth/account/two-factor/verify`            | 12 per window     |
| `POST /auth/account/two-factor/totp/confirm`      | 12 per window     |
| `DELETE /auth/account/two-factor/methods/:method` | 12 per window     |
| `POST /auth/account/two-factor/recovery-codes`    | 12 per window     |
