# MCP server

`@appweaver/mcp` exposes the application to AI agents (Claude, Cursor, ...) over the Model Context Protocol: the
resource actions a model opts into and the custom tools of `createMcpTool`. Nothing is exposed unless declared, every
tool runs as the authenticated user so the resource policies apply, and destructive tools need two opt-ins.

```sh
npm install @appweaver/mcp   # or: weaver module add mcp
```

## Endpoint and authentication

`POST /mcp` (`mcp.routePrefix`, i.e. `/api/mcp` to put it under the API) is the Streamable HTTP transport without
sessions: a JSON-RPC message (`initialize`, `ping`, `tools/list`, `tools/call`) answered with its JSON response, `202`
for a notification, `405` for `GET` and `DELETE`. A request authenticates with the strategies of `mcp.auth` (JWT and API
keys by default); without credentials it is refused with `401` unless `mcp.anonymousEnabled`, which shows only the
`public` tools. A browser `Origin` not in `mcp.allowedOrigins` is refused with `MCP_ORIGIN_DENIED`.

The server speaks the protocol versions `2026-07-28`, `2025-11-25`, `2025-06-18` and `2025-03-26`. An older client
negotiates one with `initialize`; a stateless client of `2026-07-28` skips it and sends the version with every request,
in the `MCP-Protocol-Version` header or the `io.modelcontextprotocol/protocolVersion` key of the `_meta` of its params.
An unsupported version is refused (`400` for the header, a JSON-RPC `-32602` error for the `_meta`), its `data` listing
the supported versions.

```sh
claude mcp add --transport http my-api http://localhost:3000/mcp --header "X-Api-Key: <key>"
```

`tools/list` returns only the tools the user may call.

## OAuth sign-in of the MCP clients

Opt-in with `mcp.oauth2.enabled`: an MCP client given only the endpoint URL signs its user in by itself (the MCP
authorization spec), the application acting as the authorization server:

1. A request without credentials gets `401` with `WWW-Authenticate: Bearer resource_metadata="..."`, the protected
   resource metadata (RFC 9728) at `/.well-known/oauth-protected-resource/mcp`, naming `app.hostname` as the issuer
   of `/.well-known/oauth-authorization-server` (RFC 8414).
2. `POST /oauth/register` (RFC 7591) registers a public client of HTTPS or loopback redirect URIs, stored nowhere: the
   `client_id` holds them, signed with the JWT secret or private key.
3. `GET /oauth/authorize` (code flow, PKCE `S256`, `resource` checked) shows a page naming the client and its
   redirect host, with a link per OAuth2 provider of `security.oauth2` (`mcp.oauth2.providers` picks them), signing
   in through `/auth/login/<provider>` like the API, and with `mcp.oauth2.passwordEnabled` a form signing in with the
   email and password (see [below](#password-sign-in)). Back at `/oauth/callback`, the user confirms the password of
   an existing account the provider account links to, then passes 2FA when required, on the forms of
   `POST /oauth/sign-in`.
4. `POST /oauth/token` exchanges the code, then the refresh token, for the JWTs of the API login. A refresh token is
   used once, like on `POST /auth/refresh` (see [security](./security.md#token-lifetimes-and-refresh-rotation)): a
   replayed or revoked one, or one of a user who has to pass 2FA or enrol a method now, answers `invalid_grant`, and
   the client authorizes again.

```json
{
  "app": {
    "hostname": "https://api.example.com"
  },
  "mcp": {
    "oauth2": {
      "enabled": true
    }
  },
  "security": {
    "oauth2": {
      "google": {
        "enabled": true,
        "clientId": "...",
        "clientSecret": "..."
      }
    }
  }
}
```

- `security.allowedRedirectHosts` must allow the host of `app.hostname`, and `mcp.auth` keep `jwt` (the default).
- The tokens are valid for the whole API, like the login's, and a logout revokes them.
- With `mcp.anonymousEnabled` there is no `401`, so no client starts the sign-in.

### Password sign-in

`mcp.oauth2.passwordEnabled` adds an email and password form to the sign-in page, below the provider links or alone
without a provider, for the users without a provider account. It posts to `POST /oauth/sign-in`, signs in with
`AuthService.login` like `POST /auth/login`, then asks for the 2FA code when the user must pass it.

- It is counted with the logins of the API by `checkLoginRateLimit` of `@appweaver/web`: 12 sign-ins of an IP address
  per minute across both, not 12 more ([security.md](./security.md#auth-routes)). A wrong password or the limit shows
  the page again with the error (`401`, `429` with `Retry-After`, `503` while the store fails) and a new state.
- It needs `formsEnabled`, and is left out with a warning while the login requires a bot check (`login` in the
  `authRoutes` of `security.recaptcha` or `security.turnstile`), since the page cannot run the widget.
- The page shows the client and the host of its redirect URI: since any client may register, a link of an
  impersonating client is told apart only by that host, as with the providers.

### Sign-in pages

The pages are `mcp/sign-in`, `mcp/password`, `mcp/two-factor` and `mcp/error`, never cached nor framed. A wrong
password of an account to link sends the user back to the client to start again (`access_denied`), like
`/auth/exchange-token`. `POST /oauth/sign-in` has a secure rate limit, failing with `503` while its store fails. The 2FA
form
verifies a code of the default method of the user, sends a new code, or switches to another method of the user or to
a recovery code; a wrong code is retried until `maxAttempts`, then the client gets `access_denied`.

Each page renders the `mcp/<page>.html` template of the template engine when the application has one, otherwise a
plain HTML page, in the locale of `Accept-Language`. The texts are the `mcp.*` translations, defined in English by the
framework and overridden by `locales/<locale>.json`, the provider names included (`mcp.signIn.providers.google`, a
provider without one shown by its name). A project with the `mcp` and `templates` modules starts with the
four templates and their `layouts/page.html` layout, in the card style of the email layout.

| Page         | Data                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| `sign-in`    | `client`, `host`, `providers` (`{ name, label, url }`), `error`, and `action`, `state` of the password form |
| `password`   | `action`, `state` (posted back as `state`), `error`                                                         |
| `two-factor` | `action`, `state`, `error`, `hint`, `methods` (`{ value, label, selected }`)                                |
| `error`      | `message`                                                                                                   |

The forms post `state`, with `username` and `password` (the password form), `password`, or `code`, `method` and
`action` (`verify` or `resend`).

`mcp.oauth2.formsEnabled: false` removes the forms (`POST /oauth/sign-in` answers `404`) and refuses the users who
must confirm a password or pass 2FA with `access_denied`. The consent page of `/oauth/authorize` always shows.

## Resource tools

Opt a model in with the `mcp` key of `createRoutes`, like `events`:

```ts
export default createRoutes({
  modelName: 'post',
  defaults: { roles: ['editor'] }, // the API routes, and the tools by default
  delete: { roles: ['admin'] },
  mcp: {
    description: 'The articles of the blog.',
    actions: ['find', 'query', 'aggregate', 'create', 'delete'],
    exclude: ['internalNote'], // fields left out of the results, filters, sorts, aggregations and writes
    maxLimit: 20, // default: mcp.maxLimit
    cache: 10_000 // TTL in ms with mcp.cache.enabled, or false
  }
});
```

A tool has the access of its API route (`public`, `roles`, `permissions`, from the route or the `defaults`), so the
agents of a user can do what the user can do through the API. The `mcp` config overrides it for every action
(`mcp: { public: true, ... }`) or for one (`{ action: 'delete', roles: ['admin'] }`), the action first. The API route
may be excluded, the tool still runs. The resource events of `@appweaver/realtime` default the same way to the access
of the `find` route.

| Tool             | Arguments                                                | Kind        |
| ---------------- | -------------------------------------------------------- | ----------- |
| `post_find`      | `{ id }`                                                 | read-only   |
| `post_query`     | `{ filter?, sort?, page?, size?, cursor? }`              | read-only   |
| `post_aggregate` | `{ select, filter?, dateField?, from?, to?, interval? }` | read-only   |
| `post_create`    | the create body of the model                             | write       |
| `post_update`    | `{ id, data }`                                           | destructive |
| `post_delete`    | `{ id }`                                                 | destructive |

- The tool names are the snake case of the model and the action (`blog_post_query`).
- The query filter covers the visible scalar fields: a value, or the operators `_eq`, `_ne`, `_gt`, `_gte`, `_lt`,
  `_lte`, `_in`, `_exists` (and `_contains`, `_starts`, `_ends`, `_ilike` on texts), combined with `_or`. The sort is
  `{ field: 'asc' | 'desc' }`.
- The results are projected onto the response schema of the model, its relations included (no hidden fields, i.e. no
  password hash of an author), and the `exclude` fields are left out of the results, the filter, the sort, the
  aggregations and the arguments of `create` and `update`, which refuse them (`/data/<field>: unknown property`): a
  required field excluded is set by a default or a hook of the service.
- An aggregation ranges over `dateField`, `createdAt` by default, or the first visible date field when `createdAt` is
  excluded or not a field. Without any visible date field the tool takes no range (`dateField`, `from`, `to`,
  `interval`).
- The string formats of the arguments are checked (`date-time`, `email`, `uuid`, ...), a date with its time zone, i.e.
  `2026-11-19T14:37:00Z` or `2026-11-19T15:37:00+01:00`.
- The schemas are published as plain JSON Schema, the model references inlined.

## Custom tools

```ts
export const refundOrder = createMcpTool({
  name: 'refundOrder',
  description: 'Refunds a paid order',
  input: Type.Object({ orderId: Type.Integer(), reason: Type.String() }),
  output: Type.Object({ refundId: Type.String() }), // optional
  roles: ['support'], // or public / permissions
  destructive: true, // or readOnly: true
  handler: ({ orderId, reason }, { user, signal }) =>
    refunds.refund(orderId, reason)
});

createMcpTool({ ...getOrder, roles: ['support'] }); // an AI tool of createAiTool (parameters, execute)
```

The arguments are validated against `input` (defaults filled in) before the handler runs, an argument it does not
declare refused like in the API (`<path>: unknown property`, its objects published with `additionalProperties: false`),
so a resource tool never filters, sorts or writes a hidden or excluded field. The `signal` is aborted once the client
leaves before the answer. A text result is returned
as text, any other value as JSON text and `structuredContent` (an array or a scalar as `{ result }`).

## Caching

Opt-in with `mcp.cache.enabled` (and `cache.enabled`): the successful results of the read-only tools are cached per
tool, arguments and user (and API key) for `mcp.cache.ttl` ms (default `5000`).

- `find`, `query` and `aggregate` resource tools: evicted when their model or an included model changes. The `cache`
  of the `mcp` config sets their TTL, `false` turns it off.
- Custom tools: `readOnly: true` with `cache: true | <ms>`, evicted on a change of the `cacheRelations` models.
  `cache` without `readOnly` fails with `CONFIGURATION_INVALID`.

```ts
createMcpTool({
  name: 'topPosts',
  readOnly: true,
  cache: 30_000,
  cacheRelations: ['Post'],
  handler: () => top()
});
```

## Rate limiting

Opt-in with `mcp.rateLimit.enabled`: each authenticated user makes at most `mcp.rateLimit.max` tool calls (default
`60`) per `mcp.rateLimit.window` ms (default `60000`), counted in the `Memory` provider (shared across instances with
`redis`). Past it a call returns `isError: true` with `MCP_RATE_LIMITED` and `{ limit, retryAfter }` (seconds).
Anonymous calls are not counted; the server's `rateLimit` still applies to every request.

## Destructive tools

`update`, `delete` and every tool marked `destructive` need both:

1. listing the action (or `destructive: true` on the tool), and
2. `mcp.destructiveEnabled: true` (default `false`).

Until then they are hidden, with a warning logged once. Every tool also carries the `readOnlyHint` and
`destructiveHint` annotations, so clients can ask the user before running it.

## Errors and limits

A failed call returns `isError: true` with `{ code, message, details }` of an Appweaver error (`MCP_INPUT_INVALID`
for invalid arguments, `RESOURCE_NOT_FOUND`, ...); any other error is logged and returned as `INTERNAL_ERROR`. A
result over `mcp.maxResultSize` fails with `MCP_RESULT_TOO_LARGE`. An unknown tool, or one the user may not call, is
the JSON-RPC error `-32602`.

## Logging, telemetry, testing

Every call is logged at the info level (`mcp.logCalls`): the tool, the user, the duration and the outcome. Every call
is a `tools/call <tool>` server span (`mcp.method.name`, `gen_ai.tool.name`) with the `mcp.server.operation.duration`
metric (`telemetry.instrumentations.mcp`).

```ts
const mcp = createMcpClient((request) => app.server.inject(request), {
  headers: { 'x-api-key': key }
});
const tools = await mcp.listTools();
const { structuredContent, isError } = await mcp.callTool('post_find', {
  id: 1
});
```

`createMcpClient` of `@appweaver/testing` sends the JSON-RPC requests through `inject`, as the user of the headers.
