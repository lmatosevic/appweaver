# Audit log

The audit log of `@appweaver/data` and `@appweaver/web` records who did what: every request of the server, by an
authenticated user or an anonymous one, and the changed fields of every record the resource services create, update
and delete. It is off by default:

```json
{
  "config": {
    "audit": {
      "enabled": true,
      "retention": "90d"
    }
  }
}
```

Enabling it adds the `AuditLog` and `AuditChange` models, so run `weaver generate` and `weaver migration new
add_audit_log` afterwards. `AuditLog` in `database.keepTables` keeps both tables while the audit log is disabled, like `ApiKey` does
for the API keys, so the next migration does not drop the history.

## Tables

`AuditLog` holds one entry per request, or per change made outside of a request:

| Field                                     | Description                                                                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                                      | A UUIDv7, so the entries sort by time.                                                                                                     |
| `category`                                | `auth`, `read`, `write`, `change` (a change made outside of a request) or `custom`.                                                        |
| `source`                                  | `http`, `mcp`, `realtime`, `job`, `task` or `system` (no scope, i.e. a queue worker).                                                      |
| `action`                                  | The resource action (`update`), the auth route (`auth.login`), the tool (`mcp.post_create`).                                               |
| `method`, `route`, `path`, `query`        | The request: its route template (`/api/posts/:id`) and its redacted query.                                                                 |
| `body`                                    | The redacted JSON body, with `audit.requestBody` only.                                                                                     |
| `status`, `errorCode`, `duration`         | The response status, the error code of a failed request, the duration in milliseconds.                                                     |
| `userId`, `authType`, `apiKeyId`          | The authenticated user, or the one a sign-in signs in, empty for an anonymous request. A plain value without a relation, kept on deletion. |
| `tenantId`                                | With `tenancy.enabled`: the tenant of the user making the request or signed in by it, also on its `AuditChange` rows.                      |
| `ip`, `userAgent`, `requestId`, `traceId` | The client and the request, the trace of the telemetry.                                                                                    |
| `model`, `resourceId`                     | The record of a resource route, or the one record a request changed (i.e. created).                                                        |
| `metadata`                                | Free JSON of the entries of the application.                                                                                               |
| `createdAt`                               | When the request started.                                                                                                                  |

`AuditChange` holds one row per changed record, deleted with its entry: `model`, `resourceId`, `action` (`create`,
`update`, `delete`) and `diff`, the changed fields as `{ field: { from, to } }`, `from` absent on a create and `to`
absent on a delete. A relation is compared by the ids of its records, a value longer than `audit.maxValueSize` is
truncated, and an update changing nothing is not recorded.

## Categories

Each category is switched and kept on its own, its empty `retention` falling back to `audit.retention`:

| Section         | Default | Records                                                                                                                                      |
| --------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `audit.auth`    | on      | The routes of `security.routePrefix` and `security.account.routePrefix` (login, OAuth2, wallet sign-in, 2FA, account), failed ones included. |
| `audit.read`    | off     | The `find`, `query`, `aggregate` and `export` routes, and the `GET` routes.                                                                  |
| `audit.write`   | on      | The create, update, delete, bulk and file routes, and the routes of the other methods.                                                       |
| `audit.changes` | on      | The diffs of the records. Off, no `AuditChange` is written at all.                                                                           |
| `audit.custom`  | on      | The entries of `AuditService.record`.                                                                                                        |

The changes of a request whose category is disabled are still recorded, each with an entry of its own (`change`), so
`audit.write.enabled: false` keeps the history of the records without an entry per request.

## Excluding

- `audit.excludePaths`: URL paths, exact or a prefix ending with `*`. The health check, Swagger, static file and
  template preview routes are always left out, and so are the `OPTIONS` requests.
- The webhook and return routes of `@appweaver/payments` and its read-only record routes are left out too
  (`audit: false`). Its action routes (a refund, a capture, a subscription) are recorded like any custom route.
- The webhook routes of `@appweaver/messaging` are left out too (`audit: false`): a received message is recorded by
  its `InboundMessage` record.
- `audit.excludeModels`: whole resources, their routes and their changes.
- `audit.excludeActions`: an action of every model (`find`, `export`, `auth.refresh`) or of one (`Post.update`).
- The `audit` option of a route: `false` leaves the route and the changes it makes out, an object sets the category
  and the action of its entries.

```ts
registerRoute((router) => router.post('/invoices/:id/send', sendInvoice), {
  audit: { category: 'custom', action: 'invoice.send' }
});

createRoutes({ modelName: 'Session', defaults: { audit: false } }); // every route of the resource
```

## Redaction

Passwords and secrets never reach the audit log. A value is replaced with `[Redacted]`, the change itself still
recorded, when its field:

- is `hidden` (`passwordHash`, `keyHash`) or has the `redact` option,
- is named like a secret, as the logger redacts it ([logging](./logging.md#redacted-values)): `password`, `passwd`,
  `secret`, `token`, `privateKey`, `secretKey`, `credentials`, `apiKey` and their compounds (`clientSecret`,
  `refreshToken`, `apiKeys`), `authorization`, `cookie` and `sessionId`,
- or is one of `audit.redactKeys` (`['code']` by default, the 2FA and OAuth2 codes).

The same names are redacted inside the JSON fields, the query and the body. `redact` keeps a field in the API output
while keeping its values out of the audit log:

```ts
createModel({
  name: 'Patient',
  scalars: {
    diagnosis: { type: 'string', redact: true }
  }
});
```

The `email` and `phone` of the auth model take `redact` too, to keep the contact details of the users out of the diffs
(`createAuthModel({ name: 'User', scalars: { email: { type: 'string', redact: true } } })`).

`audit.anonymizeIp` stores the client addresses without their last octet (IPv4) or their last 80 bits (IPv6).

## Writing

The entries are buffered and written in batches (`audit.flushInterval`, `audit.batchSize`), so a request never waits
for its entry, and flushed when the application stops. The flush runs `audit.flushInterval` after an entry is buffered,
so an idle application runs no timer. A batch failing is retried once with the next flush. Beyond
`audit.maxBuffer` buffered rows (an entry and each of its changes) the oldest entries are dropped with a warning, and a
request making more changes keeps its first ones, counted in the `appweaver.audit.dropped` metric
(`appweaver.audit.written` counts the written ones). The flushes write outside of the call adding the entry (its
transaction), and the services are destroyed before the drivers, so the last flush reaches the queue or the database.

A request only buffers the two states of a changed record, copied when the change is recorded (their JSON form, a
relation as the ids of its records): the diff is computed when the batch is written, so an update changing nothing is
left out then. With `audit.writeVia: 'queue'` a batch is sent as a job of the `audit` queue
(BullMQ across instances) instead of written, and the instances with `audit.writeWorker` (the default) write it, so the
API instances run no insert: `audit.writeWorker: false` on them, `true` on a worker instance. An instance with the worker
writes its last entries itself while it stops.

A change is recorded once its transaction commits, so a rolled back change leaves no trace. Only the writes of the
resource services are recorded: code writing through Prisma directly (`service.client`, `db.client()`) records its
changes itself:

```ts
import { inject } from '@appweaver/core';
import { AuditService } from '@appweaver/data';

const audit = inject(AuditService);

const previous = await tx.order.findUnique({ where: { id } });
const current = await tx.order.update({
  where: { id },
  data: { status: 'shipped' }
});
audit.recordChange('Order', 'update', previous, current);

audit.record({
  category: 'custom',
  action: 'invoice.sent',
  model: 'Invoice',
  resourceId: invoice.id
});
```

`record` takes the user, the client and the trace of the current call when the entry does not set them.

## Request scope

A change belongs to the entry of the request it is made in through the request scope of `@appweaver/core`, which the
web module creates for every request. Outside of a request, run the code in a scope to record its changes under a
source and an action:

```ts
import { runInRequestScope, setRequestScope } from '@appweaver/core';

await runInRequestScope({ source: 'job', action: 'import.products' }, () =>
  importProducts()
);

setRequestScope({ action: 'report.publish' }); // the action of the entry of the current request
```

The authentication pages are recorded like the auth routes they are served under (`auth.sign-in`,
`auth.forgot-password`, `auth.reset-password`), the passwords, codes and tokens of their forms redacted.

A request is recorded with the user it authenticates, on a `public` route too when the client sends credentials it
accepts, otherwise its entry is anonymous. A sign-in (the password login, OAuth2,
the token exchange ending the 2FA challenge) names the user it issues the tokens to in the scope (`userId`), so its
entry is theirs, and a failed one stays anonymous.

`weaver run` runs every task in a scope of the `task` source (`task.<name>`), and the MCP server names the tool of a
call (`source: 'mcp'`, `mcp.<tool>`). The actions of the realtime connections are not recorded yet, only the request
opening the connection.

## Reading

`audit.routes.enabled: true` serves the audit log with the routes of the framework: `/audit-logs` and
`/audit-changes`, `find` and `query` only, for the roles of `audit.routes.roles` (`['Admin']`), left out of the audit
log themselves, with a service and an append-only policy of each model. They are off by default.

With `tenancy.enabled` both models belong to a tenant ([security.md](./security.md#multitenancy)): an entry takes the
tenant of the user making the request, and a sign-in (the login, the OAuth2 and wallet sign-ins, the 2FA token
exchange) the tenant of the user it signs in, so the admins of a tenant read the entries of their own tenant only.
The entries of the other anonymous requests (a failed sign-in included, which names no user either), jobs and system
calls have no tenant and are read only by calls skipping the policies. A custom entry names its tenant itself:
`audit.record({ category: 'custom', action: 'import.run', tenantId })`.

For other access rules, leave them off and expose the models like the application's own resources, with a service,
its routes and a policy each (`src/resources/audit-log/`, `src/resources/audit-change/`):

```ts
// service.ts
export default createService({ modelName: 'AuditLog' });

// routes.ts: read-only, for the admins, reading the audit log left out of it
export default createRoutes({
  modelName: 'AuditLog',
  actions: ['find', 'query'],
  defaults: { roles: ['Admin'], audit: false }
});

// policy.ts: append-only, so no service call changes the history either
export default createPolicy({
  modelName: 'AuditLog',
  checkAccess: (_user, _resource, action) =>
    !['create', 'update', 'delete'].includes(action)
});
```

The same for `AuditChange`. The routes take the filters, sorts and paging of every resource route, and permissions or
`readRestrictions` of the policy (i.e. the entries of a tenant) like any resource. An entry found by its id comes with
its changes, and a change with its entry, so the history of a record is a query of the changes:

```http
POST /api/audit-changes/query
{ "filter": { "model": "Post", "resourceId": "5" }, "sort": "-createdAt" }
```

Only the `AuditService` writes the tables and only the retention deletes the entries, so keep the write routes
excluded. `samples/cms-api` exposes both models this way.

## Retention

The entries older than the retention of their category are deleted with their changes, in batches of
`maintenance.batchSize`, by the `auditRetention` maintenance job, once per cluster every hour by default
(`maintenance.jobs.auditRetention.schedule`, see the [maintenance jobs](./modules.md#maintenance-jobs)). `audit.retention:
0` keeps every entry.
