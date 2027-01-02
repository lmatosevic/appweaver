# Architecture: the packages

The design of every package of the monorepo, read on demand from `AGENTS.md` before changing a package. The rules
every change follows are in `AGENTS.md`.

## `packages/common`

Shared utilities, logger, configuration, and base types used by all other packages. Contains foundational TypeScript
interfaces, type definitions, and helper utilities consumed by every other package.

The config is split into sections declared with `defineConfig` (`packages/common/config/define-config.ts`), each in the
module it belongs to: `appConfig` and `logConfig` in `packages/common/config/app-config.ts`, the other ones in a
`<module>-config.ts` file of their package directory (`serverConfig` in `packages/web/server/server-config.ts`,
`databaseConfig` in `packages/data/database/database-config.ts`, `redisConfig` in `packages/redis/config.ts`, ...). A
section reads its keys by their short names (`serverConfig.PORT` for `SERVER_PORT`), its TypeBox schema gives the
types, and a doc comment above each key describes it. Two packages may define the same section path with their own
keys (`healthCheck` in core and web, `security.oauth2` in data and web), but a flattened key belongs to one section
only. Tests override any key with `configOverrides` of `@appweaver/common`, by its flattened name. A `Type.Record` key is
read entry by entry (`LOG_LEVELS_DATABASE`), and a record of objects property by property
(`AI_ENDPOINTS_OPENROUTER_API_KEY`, the longest property name ending the flattened name, `splitRecordEntry`).

A raw value is read from the environment, then the config files, then the `configDefaults` of the enabled modules
(`setConfigDefaults`, called by `discoverModules` with the defaults merged in the load order), then the default of the
schema. A section is parsed on its first read and cached, so setting the module defaults bumps a version that makes
every section parse again on its next read: a key read before the modules are discovered (`app.modules*`, anything
`prisma.config.ts` reads) never sees them.

The config files are found and parsed by `config/config-file.ts` of `packages/common`, each one JSON or YAML, a file in
two formats failing the start. `yaml` is loaded only for a YAML file.

A module lists its sections in the `config` of its manifest, which registers them when the module is discovered, so
`weaver generate` writes the JSON Schema of `appweaver.json` (`appweaver.schema.json`, the `$schema` of the samples and
the scaffolded projects) from the enabled modules, and the application validates them when it starts. A new section of
a framework package is added to the `config` of its manifest.

A module also lists the names of its `createLogger` loggers in the `loggers` of its manifest, which the schema
offers as the keys of `log.levels` (`definitions.logLevel`), still accepting any other name. A new logger name of a
framework package is added to its manifest, which the `module` test of the package checks with `sourceLoggerNames` of
`@appweaver/testing`.

When adding or changing a config key, make sure to also update all the following files:

- **skill/references/configuration.md**: Skill for configuration usage by AI agents
- **appweaver.example.json**: example defaults as JSON properties, each by its camelCase name in the object of its
  section, the form of the JSON Schema (`security.account.verifyEmailEnabled`, not `verifyEmail.enabled`)
- **.env.example**: example defaults as env variables

The `config-examples` test of `packages/cli` checks them against the sections of every framework module: the JSON
example in the form of the schema with valid values, `.env.example` listing every key with valid values, and
`configuration.md` naming every key. A new framework package with config is added to the `modules` of the test.

## Telemetry

The framework is instrumented with OpenTelemetry through `@opentelemetry/api` alone, a dependency of
`@appweaver/common` only, which records nothing until an SDK is registered. `packages/common/telemetry` holds the
helpers every package instruments with, and re-exports the few parts of the API they need (`SpanKind`,
`SpanStatusCode`, `Span`), so no other framework package imports `@opentelemetry/api`:

- `telemetry.ts`: `withSpan`, `startSpan`, `runInTraceContext`, `failSpan`, `currentSpan`, `currentTraceId`,
  `injectTraceContext` / `extractTraceContext`, `clientTraceContext` (the `traceparent` of a client, read as
  `telemetry.clientTraceContext` tells, for the HTTP server and the realtime actions), and the lazy instruments `telemetryCounter`, `telemetryUpDownCounter`
  and `telemetryHistogram`, created again once an SDK is registered since the metrics API has no proxy, with the
  observable `telemetryObservableGauge` and `telemetryObservableUpDownCounter`, whose callbacks report when the SDK
  collects
- `queue-telemetry.ts`: `traceQueueSend` and `traceQueueProcess`, which every `Queue` driver wraps its send and its
  worker processor with, storing the carrier with the job
- `telemetry-config.ts`: the `telemetry` section (`ENABLED`, `LOG_CORRELATION`, `CLIENT_TRACE_CONTEXT`) and `telemetry.instrumentations`, one
  switch per instrumented part, read with `telemetryEnabled('queue')`

The instrumented parts are the HTTP server (`web/telemetry/http-telemetry.ts`, the server span of a request started in
an `onRequest` hook and made active in the `createAsyncResource` of the request context), the Prisma client
(`data/database/telemetry-extension.ts`, a `$allOperations` query extension), the queues (`memory`, `bullmq`), the
`cron` scheduler, `EmailService`, `SmsService`, `CacheService` (metrics only), `weaver run`, the realtime
connections of `@appweaver/realtime` (`realtime/utils/telemetry.ts`) and the AI model and tool calls of `@appweaver/ai`
(`ai/utils/telemetry.ts`, the `gen_ai.*` conventions) and the tool calls of `@appweaver/mcp` (`mcp/utils/telemetry.ts`), the gateway calls, webhook events and events of
`@appweaver/payments` (`payments/utils/telemetry.ts`), the network calls, sent transactions and contract events of
`@appweaver/blockchain` (`blockchain/utils/telemetry.ts`), the entries the `AuditService` writes and drops
(metrics only), and the process itself (`core/health/process-telemetry.ts`, observable metrics only: CPU, memory,
event loop, V8 heap). The logger adds the
`trace_id` of the active span to every record, and `addLogDestination` lets the SDK module receive the records.

The SDK is the `@appweaver/opentelemetry` module (`packages/opentelemetry`), never a contract with providers: OTLP is
the standard every backend ingests, and `configureTelemetry` covers the rest. When instrumenting a new part:

- add its switch to `telemetryInstrumentationsConfig` and the `TelemetryInstrumentation` type
- name the spans and the attributes by the OpenTelemetry semantic conventions, the framework ones with `appweaver.`
- test it with `recordTelemetry` of `@appweaver/testing`, and document it in `skill/references/telemetry.md`

## Audit log

The audit log (`audit.enabled`) records every request and the changed fields of the records in the `AuditLog` and
`AuditChange` framework models, kept by `AuditLog` in `database.keepTables` like the API keys. `AuditService` of
`packages/data/audit` buffers the entries (a bounded buffer dropping the oldest) and writes them in batches, directly or
through the `audit` queue (`audit.writeVia`), computing the diffs of the changes when it writes them, deletes them after the retention of their
category (`audit.auth`, `.read`, `.write`, `.changes`, `.custom`), and records the diff of every `create`, `update` and
`delete` of `ResourceService` once its transaction commits. `web/audit/audit-hooks.ts` starts the entry of a request in
the request scope of core (`runInRequestScope`, created with the auth context of the request) and records it once it
responds, so a change belongs to the entry of its request. A write through Prisma directly records its change with
`AuditService.recordChange`. The framework serves them read-only to the roles of `audit.routes` once
`audit.routes.enabled` is on (`web/audit/resources/audit-routes.ts`, the service and the append-only policy in
`data/audit/resources`), otherwise the application declares their routes, services and policies itself. The values of the `hidden` and `redact` fields and the names of secrets (`isSecretName` of
`common/utils/redact-util.ts`, shared with the logger and `weaver config print`) never reach it. When adding a route
whose requests should not be recorded, set its `audit: false`, and document a new category or key in
`skill/references/audit.md`.

## Errors

Code outside the API layer never throws an HTTP error. Every module throws a subclass of the abstract `AppweaverError`
of `packages/common/errors` (`ResourceError`, `AuthError`, `DatabaseError`, ...), carrying a code of the
`ErrorCode` enum and typed details. Every error class lives in `packages/common/errors/module-errors.ts`, and the
application error codes are declared with `defineErrors` of `packages/common/errors/define-errors.ts`, with their HTTP
status and title. Only `web/errors` maps a code to its HTTP status (`errorHttpMap`) and responds with RFC 9457
problem details. Wrap the errors of Prisma calls with `toDatabaseError`, which names the violated
constraint. When adding an error code:

- add it to `ErrorCode` in `packages/common/errors/error-code.ts`, prefixed with the module raising it
- add its details to `ErrorDetailsMap` in `packages/common/errors/error-details.ts`, unless it carries none
- map it in `errorHttpMap` of `packages/web/errors/error-http-map.ts` (a missing code fails to compile)
- list it in the `errorResponses` of the routes responding with it, and in `skill/references/errors.md`

## Framework packages

The framework is split into packages, each a module (see the module system below) an application enables by depending
on it:

| Package                                                           | Holds                                                                                               |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `@appweaver/core`                                                 | The runtime: modules, lifecycle, dependency injection, the in-process drivers                       |
| `@appweaver/data`                                                 | Prisma, the resources, the auth data model, `FileService`, the seeders and the CSV export           |
| `@appweaver/web`                                                  | The Fastify server, the resource routes, the authentication, the problem details and Swagger        |
| `@appweaver/redis`, `bullmq`, `cron`, `nodemailer`, `twilio`, ... | One driver each, carrying the library it wraps as a dependency                                      |
| `@appweaver/realtime`                                             | The realtime connections over WebSocket and SSE: channels, resource events and actions              |
| `@appweaver/ai`                                                   | `AiService`: the AI models of the endpoints, streams, objects, tools, embeddings, the queue         |
| `@appweaver/mcp`                                                  | The MCP server of the AI agents: the resource actions and the custom tools                          |
| `@appweaver/openai`                                               | The `openai` AI driver, for OpenAI and every OpenAI-compatible server (Ollama, OpenRouter)          |
| `@appweaver/payments`                                             | The payments on the gateways of the `payments` config, the webhooks, the events and the emails      |
| `@appweaver/stripe`                                               | The `stripe` payment gateway driver, on the official `stripe` SDK                                   |
| `@appweaver/blockchain`                                           | The networks, wallets and contracts of the `blockchain` config, the events, the wallet sign-in      |
| `@appweaver/ethereum`                                             | The `ethereum` blockchain driver, for Ethereum and every EVM chain, on `viem`                       |
| `@appweaver/messaging`                                            | The received and sent messages of the channels of the `messaging` config, the listeners, the inbox  |
| `@appweaver/imap`                                                 | The `imap` messaging channel driver, a mailbox of an email account, on `imapflow`                   |
| `@appweaver/opentelemetry`                                        | The OpenTelemetry SDK exporting the traces, metrics and logs of the instrumentation                 |
| `@appweaver/testing`                                              | The test helpers shared by the packages                                                             |
| `@appweaver/skill`                                                | The AI agent skill (`skill/` of the repository), synced into a project by `weaver skill sync`       |
| `@appweaver/tooling`                                              | The lint, format and test tools of a project (ESLint 10, Prettier, Jest with SWC) and their configs |

The directories moved as they were, so a file keeps its path within its package (`core/server/register-route.ts` is
now `web/server/register-route.ts`). `@appweaver/common` and `@appweaver/core` are peer dependencies of every other
package, `@appweaver/data` also of `@appweaver/web`. A package imports another one by its package name, never by a
relative path.

Every package declares its entry points in the `exports` field of its `package.json`, so Node refuses a deep import of
any other file. Besides `.` and `./package.json`:

| Entry point                  | Holds                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------ |
| `@appweaver/core/config`     | The config sections of core, without loading the runtime (the CLI)                         |
| `@appweaver/core/drivers`    | The in-process drivers (`InMemory`, `NodeEvents`, `FilesystemStorage`, `MemoryQueue`, ...) |
| `@appweaver/core/internal`   | `context`, the transaction scope, `LifecycleManager`, `loadProviders` and the lease of a stored record, for the packages |
| `@appweaver/data/config`     | The config sections of data, without loading Prisma (the CLI and `prisma.config.ts`)       |
| `@appweaver/web/config`      | The config sections of web, without loading Fastify                                        |
| `@appweaver/data/internal`   | `pruneUnusedModels` and `setupDatabase`, for `weaver generate` and `weaver migrate`        |
| `@appweaver/create/scaffold` | The scaffolding engine of `weaver module`                                                  |
| `@appweaver/client/angular`  | The Angular client (`AngularClient`), with its ESM and CommonJS builds                     |
| `@appweaver/client/react`    | The React bindings (`createReactClient`, `createQueryApi`) for TanStack Query              |

`@appweaver/core/app/application` is exported for the type augmentation of `Application` by `@appweaver/web` only. A
new entry point is a file at the root of its package (`internal.ts`), added to its `exports`. The tests are not bound
by them, since Jest maps every import to the sources.

## `packages/core`

The runtime every application has, with neither a server nor a database. Organized into the following modules:

| Module         | Purpose                                                                                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/`         | `createApp`, `Application`, module discovery (`discover-modules.ts`), provider selection (`load-providers.ts`), app files, lifecycle                                                           |
| `modules/`     | The manifest of the core module (`core.ts`): every contract and its in-process driver, always enabled first                                                                                    |
| `context/`     | Dependency injection container (`define`, `inject`, `injectService`, ...), the auth user context (`runAs`), the transaction scope and the request scope of the audit log (`runInRequestScope`) |
| `cache/`       | The `Cache` stored in the `Memory` provider, its eviction indexes and `CacheService`                                                                                                           |
| `memory/`      | The in-process `memory` driver of `Memory`                                                                                                                                                     |
| `events/`      | The `node` driver of `Events`                                                                                                                                                                  |
| `pubsub/`      | The `pubsub` config and the in-process `memory` driver of `PubSub`, the messages every instance receives (the realtime events)                                                                 |
| `storage/`     | The `local` filesystem driver of `Storage`                                                                                                                                                     |
| `queue/`       | The in-process `memory` driver of `Queue`, `JobResults` waiting for a job on any instance through the `PubSub`                                                                                 |
| `scheduler/`   | The scheduler config, its driver is `@appweaver/cron`                                                                                                                                          |
| `mailer/`      | `EmailService`, rendering the template emails, and the `json` mailer of development and tests                                                                                                  |
| `sms/`         | `SmsService`, sending the text messages through the `sms` queue, and the `json` SMS sender of development and tests                                                                            |
| `task/`        | `createTask` and `isTask`, the tasks `weaver run` lists and runs by name                                                                                                                       |
| `maintenance/` | `defineMaintenanceJob` and `MaintenanceService`: the jobs deleting the expired data, once per cluster and interval under a lock of the `Memory`, on a timer or the `Scheduler`                 |
| `tasks/`       | The tasks of the core module, `weaver run maintenance [job]`                                                                                                                                   |
| `template/`    | The template config and `registerTemplate` / `registerTemplateHelper`, the engine is `@appweaver/handlebars`                                                                                   |
| `locale/`      | Locale service — translating the dotted keys of the nested JSON translation files, with the framework's own English translations                                                               |
| `health/`      | `HealthService` (the checks, and the readiness the lifecycle sets), the `node:http` health listener of an app without web, and the system metrics: `SystemMetricsService` (the sampler, the `IMetricsSource` sections, the listeners of the samples), `RuntimeProbe` (the CPU and event loop differences between two readings), `metrics-schema.ts` (the sample), `process-telemetry.ts` (the same readings as observable OpenTelemetry metrics) |
| `timeseries/`  | The time series config, `TimeSeriesService` (validation, direct or queued writes, queries) and the in-process `memory` driver                                                                  |
| `security/`    | The `security.store` and `security.sessionStore` configs, the `memory` security store and the `memory` session store (`store/`)                                                                |
| `types/`       | `ApplicationContext`                                                                                                                                                                           |
| `utils/`       | `createSchemaModel`, `filesystemUsage` (the disks of the system metrics and the `storage` section of the `local` storage)                                                                      |

**Module system**: every part of the framework is a module declared with `defineModule`
(`packages/common/module/define-module.ts`): the contracts it declares, its providers (drivers) by name, its services,
its `setup`, resources, `main` and `web` parts. `discoverModules` enables the core module, the dependencies with an
`appweaver.module` field in their `package.json` (and the modules they `require`), the local manifests of
`APP_MODULES_PATTERN` and the paths of `APP_MODULES`, minus `APP_MODULES_DISABLED`, ordered by their `requires`.
`createApp` then loads the providers and services, runs the `setup` of every module (data loads the resources of the
app and the modules, web the resource routes and the `web` parts), the `main` parts, then the app files.
`loadProviders` defines the provider of every contract from its `*.provider` key: `auto` (the default) picks the
driver of an enabled module, else the fallback of core, `none` disables the contract and the services requiring it, a
name selects a provider, and a module path still loads a class. The provider names are `memory` and `redis`
(`Memory`), `memory` (`Cache`), `node` (`Events`), `memory` and `redis` (`PubSub`), `local` and `s3` (`Storage`), `database` and `memory` (`SecurityStore`), `memory` and `database` (`SessionStore`, whose `auto` takes the `memory` store first with a shared `Memory`, i.e. `redis`),
`memory` and `bullmq` (`Queue`), `smtp` and `json` (`Mailer`), `twilio` and `json` (`SmsSender`), `handlebars`
(`TemplateEngine`), `cron` (`Scheduler`),
`prisma` (`Database`), `sharp` (`ImageProcessor`), `ffmpeg` (`AudioProcessor`, `VideoProcessor`), and `database`, `timescale` and `memory` (`TimeSeries`). A new driver
goes into a module manifest with a provider name,
never into `load-providers.ts`, and is documented in `skill/references/modules.md` and
`skill/references/configuration.md`.

**Utility placement rule**: the `utils/` of a package holds helpers shared by two or more of its modules, or ones
useful to library users directly. Helpers internal to a single module go in that module's own `utils/` directory (i.e.
`data/resource/utils`), keeping `utils/` a leaf that cannot form import cycles.

## `packages/data`

The database module (`@appweaver/data`), built on Prisma, with `@prisma/client` as a peer dependency. Its `setup`
loads the resources of the application, then the `resources` of the modules.

An application may use a database it does not manage (`isDatabaseManaged()` of `database-config.ts`:
`database.managed` off, or `database.schemaSource: 'database'`, the schema of another system read with
`prisma db pull`). The parts creating database objects at a start then only check them and throw
`unmanagedSetupError` (`database-error.ts`) when one is missing or out of date: `FullTextService.setup`,
`PostgisSpatialEngine.setup` and `TimescaleTimeSeries.register` (the extension and the hypertables only, the chunk
interval and the policies being of the managing application). A new part running DDL at a start follows the same
rule. `database.clientModule` makes `createClient` load `PrismaClient` from a module resolved from the project
instead of the generated client directory, and `PrismaDatabase.onInit` rethrows a configuration error instead of
logging it as an unreachable database, which fails the start only with `database.requiredOnStart`.

| Module        | Purpose                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `database/`   | `PrismaDatabase` (the `prisma` driver of `Database`), the client factory, `runTransaction`, `toDatabaseError`, the telemetry extension, `migrationUrl` and `setupDatabase`                                                      |
| `resource/`   | Resource loading (`loadResources`), `ResourceService`, the model, filter, sort and aggregate schemas, the query `utils/`                                                                                                        |
| `factory/`    | `createModel`, `createPolicy` and `createService`                                                                                                                                                                               |
| `security/`   | The auth data model (`createAuthModel`, `hashPassword`, `hasRole`, ...), its config, the auth models (`resources/`), the `database` security and session stores                                                                           |
| `storage/`    | `FileService`, the File model, the image, audio and video config, and `FileProcessingService`, processing the files of the `processing: 'background'` fields from the `fileProcessing` queue                                    |
| `seeder/`     | `createSeeder` and the Seeder model                                                                                                                                                                                             |
| `export/`     | `ExportService` (CSV)                                                                                                                                                                                                           |
| `timeseries/` | The `database` and `timescale` drivers of `TimeSeries` (the `<Model>Series` tables, SQL per database, the retention deletes, the hypertables) and their config                                                                  |
| `spatial/`    | The spatial fields: `SpatialService` (the spatial filters), the `postgis` and `database` engines, the Prisma extension writing the geometries and their bounding boxes, the `spatial` config                                    |
| `audit/`      | The audit log: its config sections, `AuditService` (the buffered writes, the diffs of the records, the retention deletes), the `AuditLog` and `AuditChange` models (`resources/`)                                               |
| `tenancy/`    | The multitenancy, off by default: the `tenancy` config, the `Tenant` model, service and policy (`resources/`), and `tenant-scope.ts`, the `tenant` relation of the scoped models and the restrictions `ResourceService` applies |
| `types/`      | The auth and storage types, and the generated types of the framework models (`generated.ts`)                                                                                                                                    |
| `utils/`      | Helpers shared by the modules or meant for library users: export, file, model, policy, record and virtual field utilities, the write data mapping of the Prisma extensions                                                      |
| `prisma/`     | The generated Prisma schema, client and migration of the framework models                                                                                                                                                       |

**Data development scripts** (run from `packages/data`):

```bash
# Generate TypeScript types and Prisma schema from resource model files
# Scans all model.ts files, emits typed interfaces + a Prisma schema, and
# places the generated Prisma client at ./prisma/client.
npm run generate

# Completely reset and recreate the development database
# Use whenever the schema has changed substantially and you want a clean slate.
npm run regenerate:db
```

**IMPORTANT**: whenever a resource schema in `packages/data` changes — any `model.ts` under `security/resources/`,
`storage/resources/`, `seeder/resources/`, etc. (adding, removing, or altering a scalar, relation, virtual field, or
index) — you must regenerate the types and the Prisma directory contents, then recreate the test database:

```bash
cd packages/data
npm run generate      # refresh types/generated.ts, prisma/schema.prisma and prisma/client
npm run regenerate:db # drop dev.db and prisma/migrations, then recreate the init migration from the new schema
```

The `appweaver.json` of `packages/data` (never published) lists every framework model `database.keepTables` takes
(`keepsTable` of `data/database/database-config.ts`), so `npm run generate` emits every framework model whatever the
environment.

A stale `prisma/client` makes Prisma reject writes with a misleading "Unknown argument" naming an _unrelated_ field
(usually `createdById`) — suspect regeneration before the calling code.

`weaver generate` runs from the built `node_modules/@appweaver/cli`, and the model files of `data` import the built
`@appweaver/core` and `@appweaver/common`, so run `npm run build` before `npm run generate` (if the build fails on the
stale types, it still emits: run
`node tools/copy-packages.js`, generate, then build again).

When a framework package changes the database structure, recreate the databases of every sample: `npm run build`,
`npm run samples:manage -- run generate`, then `npm run samples:manage -- regenerate-db` (the containers running).

## `packages/web`

The HTTP module (`@appweaver/web`), built on Fastify. Its manifest `requires` `@appweaver/data`, and its `setup` loads
the resource routes of the application (`RESOURCE_ROUTES_PATTERN`), then the `web` part of every module. It augments
`Application` with `app.server` and `app.spec()`.

| Module        | Purpose                                                                                                                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/`     | Fastify server creation, the `HttpServer` lifecycle service, `registerRoute`, `registerPlugin`, `registerModel`, Swagger/OpenAPI                                                              |
| `resource/`   | The resource routes and their schemas, the route loader (the `setup`) and the route `utils/`                                                                                                  |
| `factory/`    | `createRoutes`                                                                                                                                                                                |
| `security/`   | Authentication and authorization — `AuthService`, JWT, OAuth2, API key, basic auth, reCAPTCHA, Turnstile, account management, 2FA (`two-factor/`: `TwoFactorService`, TOTP), the sessions of a user (`session/`: `SessionService` and its routes), the tokens in `HttpOnly` cookies with their CSRF token (`jwt/jwt-cookies.ts`), `access-util.ts` |
| `errors/`     | The API error layer: error code to HTTP status map (`errorHttpMap`), RFC 9457 problem details, error handler and `errorResponses` schemas                                                     |
| `health/`     | The health check, readiness and system metrics routes, their config, and who may read them (`health-access.ts`: `healthCheck.auth`, the roles and permissions of the health check and of the metrics) |
| `cache/`      | The response caching of the routes                                                                                                                                                            |
| `storage/`    | The file routes                                                                                                                                                                               |
| `timeseries/` | The time series routes of the models with `series` fields and their schemas                                                                                                                   |
| `template/`   | The template preview route of development                                                                                                                                                     |
| `telemetry/`  | The OpenTelemetry server spans and metrics of the requests (`registerHttpTelemetry`, `requestSpan`) and their `telemetry.http` config                                                         |
| `audit/`      | The audit log of the requests (`registerAuditHooks`, `auditRequestScope`) and its `audit` keys, the application exposing the audit models with routes of its own                              |
| `types/`      | The `Server` and `Router` types, the Fastify extensions and the HTTP auth types                                                                                                               |

The authentication pages (`security/pages/`) are a flow registry: `sign-in-flow.ts` holds the steps every sign-in
shares (the providers, the password form, the password of an account to link, 2FA), and a flow names only how a
sign-in ends, `auth-page-routes.ts` with a redirect and a one-time token (`security.pages`), `@appweaver/mcp` with an
authorization code. `auth-pages.ts` renders a page (`auth/<page>.html` or plain HTML) with its headers, and
`page-security.ts` binds the forms to the browser. A new page is added to `AuthPage`, to the plain HTML, to the
scaffolded templates of `web+templates` and to the `auth` translations of `@appweaver/core`.

The shared schemas of the server are kept by `sharedSchemaStore` (`server/schema-store.ts`, the
`schemaController.bucket` of `requestValidation`): Fastify adds a schema to every context existing by then with a copy
for each, so the contexts created before the `schemas` plugin each compiled a validator of their own for the same
schemas. The store keeps one copy per server, which `strictValidator` and `referencedSerializer` key their caches by,
so nothing may change a schema read with `getSchema` or `getSchemas`. A context still keeps the schemas added inside
it to itself.

## Driver packages

`packages/{redis,bullmq,cron,nodemailer,twilio,handlebars,sharp,ffmpeg,s3}` each hold one driver, its `module.ts` manifest and,
when it has one, its `config.ts` section. The library a driver wraps is a dependency of its package, so an application
installs `@appweaver/redis`, never `ioredis`. `@appweaver/twilio` holds two drivers on the Twilio SDK, the SMS sender
and the messaging channel receiving and sending messages: `twilio-client.ts` creates the SDK client of both with an
`httpClient` sending through the `fetch` of the runtime, so its requests are traced, mocked by the tests and bound
to `sms.twilio.apiUrl` and the timeout. `@appweaver/ffmpeg` has no dependency: it runs the `ffmpeg` and `ffprobe` binaries of the
machine with `execFile` (`utils/ffmpeg-util.ts`), an upload in a temporary file (`transcodeUpload`), a few at once
(`Limiter`). The `assertAvailable` of its processors fails the startup when a binary cannot be run: `FileProcessingService`
calls it when it is ready, only in an instance transcoding a file field with the processor, so an API instance sending
its files to a worker needs no binary. Its two processors share those helpers, the arguments
of each built by `utils/audio-util.ts` and `utils/video-util.ts`, which force the demuxer of the MIME type so the
format of an upload is never guessed from its content. The video one stores every upload in one format, so
`VideoProcessor.output` tells `FileService` the MIME type and the extension before the file is named. Its tests of the transcoding run the binaries, so they are skipped on a
machine without FFmpeg and required in the CI, which installs it in the test job. `@appweaver/s3` stores the files in
a bucket through the AWS SDK (`S3Storage`): a file keeps the name the `local` storage gives it as its object key, after
`storage.s3.prefix`, an upload is a multipart upload of `@aws-sdk/lib-storage`, and `url()` signs a URL the files route
redirects to. The SDK checksums are sent only when required, which the S3-compatible services need. Its tests run the
real SDK against `test/fixtures/fake-s3.ts`, an in-memory HTTP server of the S3 calls the driver makes.

| Package                 | Driver                                         | Provider                                      | Config                                                               |
| ----------------------- | ---------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------- |
| `@appweaver/redis`      | `RedisMemory`, `RedisPubSub`                   | `redis` (`Memory`, `PubSub`)                  | `redisConfig` (`memory.redis`), `redisPubSubConfig` (`pubsub.redis`) |
| `@appweaver/bullmq`     | `BullQueue`                                    | `bullmq` (`Queue`)                            | — (requires `@appweaver/redis`)                                      |
| `@appweaver/cron`       | `CronScheduler`                                | `cron` (`Scheduler`)                          | —                                                                    |
| `@appweaver/nodemailer` | `SmtpMailer`                                   | `smtp` (`Mailer`)                             | `smtpConfig` (`mailer.smtp`)                                         |
| `@appweaver/twilio`     | `TwilioSms`, `TwilioChannel`                   | `twilio` (`SmsSender`, `MessageChannel`)      | `twilioConfig` (`sms.twilio`)                                        |
| `@appweaver/handlebars` | `HandlebarsTemplateEngine`                     | `handlebars` (`TemplateEngine`)               | —                                                                    |
| `@appweaver/sharp`      | `SharpImageProcessor`                          | `sharp` (`ImageProcessor`)                    | —                                                                    |
| `@appweaver/ffmpeg`     | `FfmpegAudioProcessor`, `FfmpegVideoProcessor` | `ffmpeg` (`AudioProcessor`, `VideoProcessor`) | `ffmpegConfig` (`ffmpeg`)                                            |
| `@appweaver/s3`         | `S3Storage`                                    | `s3` (`Storage`)                              | `s3Config` (`storage.s3`)                                            |

## `packages/opentelemetry`

The OpenTelemetry SDK module (`@appweaver/opentelemetry`), carrying the SDK packages (`@opentelemetry/sdk-trace`,
`sdk-metrics`, `sdk-logs`, the OTLP HTTP exporters and the `fetch` instrumentation) as dependencies. It has no
contract and no provider: its manifest lists its config sections and one lifecycle service.

| File                     | Purpose                                                                                                              |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `config.ts`              | The module keys of `telemetry` (service, exporter, endpoint, headers), `telemetry.traces`, `.metrics` and `.logs`    |
| `sdk.ts`                 | `startTelemetry`: the resource, the providers, the exporters of the config, the global registration and the shutdown |
| `configure-telemetry.ts` | `configureTelemetry`, the functions changing the `TelemetryOptions` the SDK is started with                          |
| `log-bridge.ts`          | `createLogBridge`, emitting the pino records of `addLogDestination` as OpenTelemetry log records                     |
| `telemetry-service.ts`   | `TelemetryService`, starting the SDK on `onInit` and flushing and stopping it on `onTerminate`, after the drivers    |

The exporter defaults to `otlp`, and to `none` in the `test` environment. An endpoint or a header the config leaves
out is read by the exporters from the standard `OTEL_EXPORTER_OTLP_*` environment variables. An SDK already registered
is left in place. The versions of the `@opentelemetry/*` packages move together: the `3.x` SDK packages, the `0.30x`
exporters and the API version the SDK peers on, the same in the root, `common`, `testing` and this package.

## `packages/realtime`

The realtime module (`@appweaver/realtime`), requiring `@appweaver/web`, with `@fastify/websocket` (and `ws`) as
dependencies. A client subscribes over a WebSocket or Server-Sent Events to the channels of `createChannel` and to the
resource events of the models whose `createRoutes` sets `events`, calls the actions of `createRealtimeAction`
(with a result, or fire-and-forget without an `id`), and receives the streams of chunks of the streaming actions and of
`createStream`. Nothing is exposed unless declared. Every message of a channel goes through the `PubSub` contract of
core (`memory`, or `redis` of `@appweaver/redis` to reach every instance), while the `Events` stay in the process.

| File                          | Purpose                                                                                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `config.ts`                   | The `realtime` section: the routes, the transports, the tickets, the limits                                                                                  |
| `channel.ts`, `action.ts`     | `createChannel` and `createRealtimeAction`, defined in the context under their symbols                                                                       |
| `gateway/realtime-gateway.ts` | `RealtimeGateway`: the connections and their subscriptions, the delivery checked per user, the actions, and the bridge of the resource events to the pub/sub |
| `gateway/ticket-service.ts`   | `TicketService`: the one-time tickets of the connections, kept in the `Memory`                                                                               |
| `health/`                     | The `health.metrics` stream of the system metrics (`metrics-stream.ts`, created in the `main` part with the access of the metrics route) and `HealthMetricsPublisher`, writing the samples of the instance under its key while it has subscribers |
| `transport/`                  | `SseConnection` and `WsConnection`, the transports of a `RealtimeConnection`                                                                                 |
| `web/realtime-routes.ts`      | The web part: the WebSocket plugin and the ticket, events, ws and actions routes                                                                             |
| `web/realtime-spec.ts`        | The `x-appweaver-realtime` extension of the OpenAPI document (`registerSpecExtension` of web)                                                                |
| `stream/create-stream.ts`     | `createStream`, the streams of a key, defined in the context under their symbol                                                                              |
| `stream/stream-instance.ts`   | `StreamInstance`: the sequence, the frames encoded once, the replay, the coalescing, the slow subscribers                                                    |
| `stream/stream-hub.ts`        | `StreamHub`: the streams of the instance, the streaming actions, and the relay between the instances                                                         |
| `gateway/connection-sink.ts`  | `ConnectionSink`, a subscriber of a stream writing to a connection; `transport/response-sink.ts` over HTTP                                                   |
| `gateway/action-call.ts`      | `ActionCall`: a call with a stream or an input, kept by the gateway until it ends, ended on a user change                                                    |
| `stream/input-stream.ts`      | `InputStream`: the chunks a client streams to an action, read as an async iterable, paced by credits                                                         |

A change of a user of the auth model reaches their connections on every instance through the pub/sub: a logout, a
disabling or a deletion closes them (`revoke`), any other change loads the user again and removes the subscriptions it
lost (`refresh`). Redeeming a ticket loads the user as it is now (`utils/auth-user.ts`). A resource
event reaches a user when `ResourceService.checkEventAccess` passes as that user: the `events` callback of
the policy, or the `checkAccess` of a `find` and the `readRestrictions` matched in memory (`matchesWhere` of
`data/resource/utils/where-util.ts`), with a `count` of the database for a relation filter: one query per event and
distinct subscribed user, a known cost left to the `events` callback of a busy model. The record of an event is
computed once per distinct subscribed user too, as that user (`utils/event-record.ts`): its relations restricted by the
`inclusionRestrictions` of their models, never the ones of the writer. The protocol, the close codes and
the client are documented in `skill/references/realtime.md`.

A stream checks a subscriber once, when it subscribes (and on a `refresh`), never per chunk: a chunk is encoded once
(`StreamFrame`) and written to the connections of the instance directly, a subscriber being a `StreamSink`. It reaches
another instance only while one of them announces a subscriber of its key on the control channel
(`realtime:_streams`), in batches of `streamRelayFlushInterval` on the channel of the key, the binary chunks as base64.
`stream/` never imports the gateway, the transports, the web part, the channels, `@appweaver/web` or
`@appweaver/data`, so it can move to a package without a server; the gateway sets how its errors are formatted
(`setStreamProblemFormat`).

A call of an action with a stream or an input is an `ActionCall` of `RealtimeGateway.calls`, over the WebSocket and
HTTP alike: a `revoke` (logout, disabling, deletion) ends the calls of the user at once with `REALTIME_ACTION_DENIED`,
and a `refresh` ends the ones whose action the user can no longer call. An input (`input` of an action) is sent over
the WebSocket only, as `input` messages or binary messages (`1`, the length of the ID, the ID, the bytes), paced by the
`input.credit` messages of the server instead of the rate limit. A stream with `resource: { model, id? }` lets subscribe
the users the `find` of the record passes for, as themselves, so the policy of the model decides.

On shutdown the `preClose` hook of the server runs `RealtimeGateway.drain()`: new connections and calls are refused
(`REALTIME_SHUTTING_DOWN`), the connections close with `1012` except the ones streaming an input, and the calls get
up to `realtime.shutdownGracePeriod` to end. A streaming action is relayed like a stream of a key, under the
`$action` topic of its stream ID with its owner in the snapshot, so a client resuming it on another instance reads it
from the draining one (`StreamHub.resumeAction`), a cancellation travels back as a `cancel` control message, and its
owner lingers it only once no instance relays it.

## `packages/ai`

The AI module (`@appweaver/ai`), requiring only core. `AiService` calls the models of the endpoints of the `ai` config:
an endpoint is a named server completed by its preset (`driver/presets.ts`), a model reference is `<endpoint>:<model>`
split at the first `:`, and an alias is a reference or a list of them tried in turn on a retriable error. The drivers
are `AiDriver` providers of driver modules, a contract no module declares, so `loadProviders` ignores them:
`ModelRegistry` loads an endpoint's driver by name from `context.modules.enabled` and creates it once per endpoint, so
every installed driver is usable at once. The `mock` driver is built in, `registerAiDriver` registers one without a
module.

| File                    | Purpose                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `config.ts`, `types.ts` | The `ai` section (endpoints are a record of objects), the messages, requests and stream parts |
| `driver/`               | `AiDriver`, the presets, `ModelRegistry` and the `mock` driver                                |
| `service/ai-service.ts` | `AiService`: one step loop (`run`, `steps`) serving generate and stream, objects, the queue   |
| `service/`              | `AiStream`, `AiObjectStream` and the prompt types                                             |
| `tools/create-tool.ts`  | `createAiTool`, registered by name for the queued prompts                                     |
| `utils/`                | Partial JSON, SSE and stream writer helpers, similarity, the `gen_ai` telemetry               |

A capability the model lacks fails before the request with `AI_CAPABILITY_UNSUPPORTED`. `generateQueued` waits with
`JobResults` of core, `streamQueued` relays the worker's parts on `ai:stream:<id>` of the `PubSub`. A driver of another
API is a package with an `AiDriver` provider, tested with `testAiDriverContract`.

`@appweaver/openai` holds the `openai` driver on the official `openai` SDK (Chat Completions, Embeddings), the preset
options setting `maxTokensParam`, `reasoningParam` and `streamUsage`. The SDK rejects an undefined request option and
ends an aborted stream without an error, so the driver omits the former and checks the signal after the latter.

## `packages/mcp`

The MCP server (`@appweaver/mcp`), requiring `@appweaver/web`, implemented on Fastify without the MCP SDK: the
Streamable HTTP transport without sessions (`web/mcp-routes.ts`, `POST` of a JSON-RPC message, `405` for `GET` and
`DELETE`) and the methods `initialize`, `ping`, `tools/list` and `tools/call` (`server/mcp-server.ts`). Nothing is
exposed unless declared: the actions of the `mcp` key of `createRoutes` (`tools/resource-tools.ts`, `<model>_<action>`,
a simple filter of the visible scalars, the results projected onto the response schema by `projectRecord` of
`@appweaver/data`, relations included) and the tools of
`createMcpTool` (`tools/create-tool.ts`, which also takes an AI tool). A tool runs as the user of the request, listed
only for the users its access allows, and a destructive one (`update`, `delete`, `destructive: true`) only with
`mcp.destructiveEnabled`. The schemas are published as plain JSON Schema (`utils/schema-util.ts`, the model references
inlined). A new protocol method goes into `handleMcpMessage`, and `createMcpClient` of `@appweaver/testing` calls the
server in the tests.

The OAuth 2.1 authorization server of the MCP clients (`web/oauth-routes.ts`, `mcp.oauth2`) holds the protocol only:
the discovery documents, the client registration, `/authorize` and `/token`. Its users sign in on the authentication
pages of `@appweaver/web`, where it registers the `mcp` flow (`registerSignInFlow`) issuing the authorization code.

## `packages/payments`

The payments module (`@appweaver/payments`), requiring `@appweaver/data`, with `@appweaver/web` an optional peer for
its routes. A gateway of the `payments.gateways` config is a named account at a payment provider, and several are
usable at once: `GatewayRegistry` selects the gateway of a call (its name, the resolver of the application, the
`countries`, the `currencies`, then the default one) and creates its driver once. The drivers are `PaymentGateway`
providers of driver modules, a contract no module declares, so `loadProviders` ignores them and the registry loads a
driver by name from `context.modules.enabled`, like the AI drivers. The `fake` driver is built in and refused in
production, `registerPaymentGateway` registers one without a module. The name of the gateway is stored as the
`provider` of every record and ends the URL of its webhooks.

| File                                                      | Purpose                                                                                              |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `config.ts`, `types.ts`                                   | The `payments` sections (the gateways are a record of objects), the gateway objects and the records  |
| `gateway/`                                                | `PaymentGateway`, `GatewayRegistry` and `FakePaymentGateway`                                         |
| `resources/`, `resources.ts`                              | The nine `Payment*` models, their services and read-only policies                                    |
| `service/payment-store.ts`                                | `PaymentStore`: the tables behind the database client of the resource services, in the transaction   |
| `service/payment-sync.ts`                                 | `PaymentSync`: applies an object of a gateway to its records, the only place moving their state      |
| `service/payment-events.ts`                               | `PaymentEvents`: the inbox of the webhooks and the outbox of the events, the `payments` queue worker |
| `service/payments-service.ts`, `subscriptions-service.ts` | `PaymentsService` and `SubscriptionsService`, the API of the application                             |
| `service/payment-handlers.ts`, `payment-emails.ts`        | `onPaymentEvent` and the emails of the events                                                        |
| `web/`                                                    | The webhook and return routes (a scope keeping the raw body), and the routes of `payments.routes`    |
| `maintenance/`, `tasks/`                                  | The reconciliation, redelivery and retention jobs, `payments-sync-plans` and `payments-replay`       |
| `templates/`, `locales/`                                  | The email templates and their English texts, copied into `dist` by the `files` of the package        |
| `utils/`                                                  | The minor units, the state machine of a payment, the telemetry                                       |

The rules the module keeps:

- **Amounts** are integers of minor units in `bigInt` columns, read as numbers by `PaymentStore`. No route takes an
  amount from a client.
- **A record before the call**: a payment or a subscription is stored before its gateway is called, its ID sent as
  metadata (`appweaverPaymentId`, `appweaverSubscriptionId`) and in the idempotency key of the write
  (`payment-<id>`, `checkout-<id>`, `capture-<id>`, `subscription-<id>`), so a webhook always finds its record and a
  retry never charges twice.
- **One writer of state**: the answer of a gateway call, a webhook and the reconciliation all go through
  `PaymentSync`, which moves a status with a compare-and-set (`updateWhere` on the previous status) along
  `canTransition`, and writes the `PaymentEvent` of a change in the same transaction (the outbox).
- **Webhooks**: `receiveWebhook` verifies the signature over the raw body, stores the event once
  (`PaymentWebhookEvent`, unique by `provider` and `providerEventId`) and queues it. `processWebhook` reads the object
  from the gateway again outside of any transaction (`steps`), then applies it and marks the event as processed in one
  transaction (`apply`). A service file exports only its class besides types and constants, since `defineExports`
  defines the first constructor-like export, which is why `onPaymentEvent` lives in `payment-handlers.ts`.
- **Events** are delivered at least once by the `payments` queue: the job processing a webhook event or delivering an
  event holds its record by a lease (`leasedUntil`, taken with a compare-and-set and renewed while it runs,
  `lease-util.ts` of `@appweaver/core/internal`), so an event queued twice is never processed by two jobs at once, and
  the one of a process that stopped is free a minute later. Then the email of the event is sent (`sendPaymentEmail`,
  following `sendAccountEmail`: the template when the engine has it, otherwise the plain text of the translations).
- **Cancelling** a payment that has only a hosted checkout page (no payment at the gateway yet) closes the page
  first (`expireCheckout` of the driver), so the canceled payment cannot be paid afterwards; a page paid in the
  meantime is applied, and the cancellation fails with `PAYMENT_INVALID_STATE`.
- **Subscriptions are optional** (`payments.subscriptions.enabled`, on by default). Their models, services and
  policies are in `resources/subscriptions.ts`, which the `resources` of the manifest loads only when they are on, and
  the relations to them (`subscriptionRelations` of `resources/model-util.ts`) are read from the config when the model
  files load, so the CLI generates a schema without them. Code outside of `SubscriptionsService` reaching
  `PaymentStore.plans`, `subscriptions` or `invoices` checks the config first, and writes no `subscriptionId` on a
  payment, a column that does not exist then.
- The service classes are `PaymentsService` and `SubscriptionsService`, never `PaymentService`, which is the resource
  service name of the `Payment` model (`injectService('Payment')`).

`@appweaver/stripe` holds the `stripe` driver, `StripeGateway`, on the official `stripe` SDK with its `fetch` HTTP
client (so the telemetry traces its requests and the tests mock `fetch`): PaymentIntents, Checkout Sessions,
SetupIntents, refunds, Billing subscriptions and invoices, the customer portal, and `webhooks.constructEventAsync`.
It has no config section of its own: a gateway of `payments.gateways` carries its keys. The unions of the SDK end with
an open string type, so the statuses are mapped with lookup tables, never narrowed by equality. A Stripe error becomes
a `PaymentError` in `toError`. A driver of another provider is a package with a `PaymentGateway` provider, tested with
`testPaymentGatewayContract`.

## `packages/blockchain`

The blockchain module (`@appweaver/blockchain`), requiring only `@appweaver/core`. A network of the
`blockchain.networks` config is reached by a driver, and several are usable at once: `NetworkRegistry` resolves the
network of a call (its name, the default one, the only one, then `mock`) and creates its driver once. The drivers are
`BlockchainDriver` providers of driver modules, a contract no module declares, so `loadProviders` ignores them and
the registry loads a driver by name from `context.modules.enabled`, like the payment gateways. The `mock` driver is
built in and refused in production, `registerBlockchainDriver` registers one without a module. The name of the network
is stored with every record.

| File                              | Purpose                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `config.ts`, `types.ts`           | The `blockchain` sections (networks, wallets and contracts are records of objects) and the shared types |
| `driver/`                         | The abstract `BlockchainDriver` with its capabilities, `NetworkRegistry` and `MockBlockchainDriver`     |
| `wallet/`                         | `WalletRegistry` (the accounts of the wallets, the custom signers) and `NonceManager`                   |
| `contract/`                       | `ContractRegistry` (config and `defineContract`), `BlockchainContract`, the event listeners             |
| `service/blockchain-service.ts`   | `BlockchainService`, the API of the application                                                         |
| `service/transaction-handlers.ts` | `onBlockchainTransaction`                                                                               |
| `tracking/blockchain-store.ts`    | `BlockchainStore`: the tables behind the database client of the resource services, in the transaction   |
| `tracking/transaction-tracker.ts` | `TransactionTracker`: the record of a sent transaction, its monitoring and the outbox of its events     |
| `tracking/event-poller.ts`        | `EventPoller`: the cursor of a listener, the stored events and their delivery                           |
| `tracking/blockchain-tracking.ts` | `BlockchainTracking`: the service holding the two, the `blockchain` queue worker                        |
| `resources/`                      | The `BlockchainTransaction`, `BlockchainEvent` and `BlockchainCursor` models, their deny-all policies   |
| `auth/`, `web/`                   | `WalletAuthService`, the `WalletAccounts` store of the linked wallets, the routes of the wallet sign-in |
| `maintenance/`                    | The monitor, poll and retention jobs                                                                    |
| `utils/`                          | The base units, the EIP-4361 message, the telemetry                                                     |

The rules the module keeps:

- **`@appweaver/data` and `@appweaver/web` are optional peers.** Nothing `index.ts` exports imports `tracking/`,
  `resources/`, `auth/` or `web/`, the only directories importing the two packages: the manifest loads them lazily
  (`services` with `requires: [Database]`, `resources`, `web`), and `BlockchainService` reaches the tracking and the
  linked wallets (`WalletAccounts`, behind `findWalletUser` and `getLinkedWallets`) by name
  (`inject('BlockchainTracking', false)`), so the module loads in an application of the core alone. A new import of
  `@appweaver/data` or `@appweaver/web` goes into one of these directories, never into the service, the registries or a
  driver.
- **Amounts** are `bigint` base units in the API and the drivers, decimal strings in the database and in the stored
  `args` of an event (`toJsonValue`).
- **Capabilities**: the addresses, the accounts, the blocks, the balances, the transfers and the message signatures
  are abstract in `BlockchainDriver`; the contracts, events, tokens, typed data, names and sign-in messages are
  optional, declared in `capabilities`, and throw `BLOCKCHAIN_CAPABILITY_UNSUPPORTED` otherwise. The calls of a driver
  throw only `BlockchainError` (its constructor a `ConfigurationError` for a network it cannot be built for), and never
  put the RPC URL of its network, which carries an API key, into a message. The contract is shaped after the
  account-based chains with nonces and gas; it is generalized when a driver of another kind needs it, not before.
- **Sign, store, broadcast**: a driver sends in two steps, `signTransaction` / `signContractWrite` returning the signed
  transaction with its hash, and `broadcastTransaction`, which resolves for a transaction a node already knows and
  throws `BLOCKCHAIN_NETWORK_UNAVAILABLE` only when no node answered. `BlockchainService.submit` stores the record
  between the two, so every stored transaction has a hash to be followed by, and treats an unanswered broadcast as
  sent (the record stays `pending`), any other error as a refusal (`failed`, thrown). Nothing ever marks a transaction
  as failed whose outcome is unknown.
- **Nonces**: `NonceManager` gives the transactions of a wallet on a network their nonces one after another, with a
  promise chain in the process and a lock of the `Memory` provider across the instances, remembering the last nonce
  it gave for a short while, since a node may not count a transaction it just received. The remembered nonce is
  trusted only while the count of the node moves: standing still for that while, the node has lost a transaction,
  and its count is used again, which fills the gap.
- **A record before the broadcast**: `TransactionTracker` stores a signed transaction as `pending` with its hash before
  its driver sends it, then moves its status with a compare-and-set (`pending → submitted → confirmed | failed |
  dropped`), a transaction final by `isFinal` (the confirmations of its network on top of its block, for a reverted one
  too). The handlers of a final transaction are an outbox on the record itself (`notifiedStatus`, `notifyAttempts`),
  dispatched by `BlockchainTracking` (a job of the queue, or at once) and redelivered by the monitor job, so they run at
  least once, and never in two workers at once: the one running them holds the record by its lease (`leasedUntil`, see
  `lease-util.ts` of `@appweaver/core/internal`). A send inside a database transaction only logs a warning, since the
  broadcast cannot be rolled back.
- **Events**: `EventPoller` reads the blocks after the cursor of a listener, up to the head minus the confirmations, a
  bounded number of ranges per run, and stores the events of a range and the new cursor in one database transaction, the
  cursor moved with a compare-and-set so two instances never store a range twice. The stored events are delivered by the
  `blockchain` queue (in the job itself without a `Queue`), and the ones no job finished are handed out again by the
  poll job. The worker running a handler holds its event by a lease (`leasedUntil`), so an event handed out twice runs
  once at a time. The mock chain lives in the process and its cursors in the database, so a cursor last moved before the
  first block of the mock chain is moved back to the start (`chainRestarted`).
- **The models are optional** (`blockchain.transactions.enabled`, `blockchain.events.enabled`): the `resources` of
  the manifest loads `resources/transactions.ts` and `resources/events.ts` by their flags, so a feature that is off
  gets no table, and the code reaching a table of `BlockchainStore` asks its `exists()` first.
- **Wallet sign-in** (`blockchain.auth.enabled`, EIP-4361): `WalletAuthService` issues the nonce as a one-time token
  (`OneTimeTokenPurpose.WalletSignIn`, bound to its action, user and address), and checks a message in a fixed order:
  the `Origin` of the request, the strict format, the chain, the version, the domain and URI against the allowed
  origins (the origin of the request when it has one), the statement of the action (a sign-in message never links a
  wallet), the times, the nonce (consumed before the signature is checked, so a message is never tried twice), then
  the signature through the driver. Linking asks for the password of a user having one, as linking an OAuth2 account
  does, and a network of the `mock` driver, whose signatures anyone can write, is refused outside of the `test`,
  `local` and `dev` environments. A wallet is a `ConnectedAccount` of the `wallet` provider (`eip155:<address>`, with the chain
  ID for a contract wallet), which is why `usesConnectedAccounts` of `packages/data` keeps that table for
  `BLOCKCHAIN_AUTH_ENABLED`, read from the environment since `data` never imports the module. The tokens come from
  `AuthService.signIn`, which loads the user by its ID, so 2FA, disabled users and trusted devices behave as in any
  sign-in. The routes are registered with `registerRoute` and `apiPrefix: false`, under `security.routePrefix`.
- A service file exports only its class besides types and constants, which is why `onBlockchainTransaction` lives in
  `transaction-handlers.ts`.

`@appweaver/ethereum` holds the `ethereum` driver, `EthereumDriver`, on `viem` with its `http` transports over `fetch`
(so the telemetry traces its requests and the tests mock `fetch`), a `fallback` transport over several RPC URLs. A
network resolves to a chain of `viem/chains` by its `chain` name (with the aliases `ethereum` and `local`) or is
defined from its `chainId`. The ABIs of `erc20`, `erc721`, `erc1155` and `erc4626` are built in, a custom signer
becomes a viem account with `toAccount`, and a signature is recovered offline first, then checked through the
network for a contract wallet (ERC-1271, ERC-6492). An error of viem becomes a `BlockchainError` in `toError`, from
its short message and details only. `defineEthereumContract` (`typed-contract.ts`) types the calls of a contract from
an `as const` ABI. It has no config section of its own. A driver of another network is a package with a
`BlockchainDriver` provider, tested with `testBlockchainDriverContract`.

## `packages/messaging`

The messaging module (`@appweaver/messaging`) receives messages and sends them on any channel, requiring only
`@appweaver/core`. A channel of the `messaging.channels` config is reached by a driver, and several are usable at
once: `ChannelRegistry` resolves a channel by its name and creates its driver once. The drivers are
`MessageChannel` providers of driver modules, a contract no module declares, so `loadProviders` ignores them and the
registry loads a driver by name from `context.modules.enabled`, like the payment gateways and the blockchain
drivers. The `memory` driver is built in and refused in production, the `email` and `sms` ones are built in
too, and `registerMessageChannel` registers one without a module. The name of the channel is stored with every record.

| File                    | Purpose                                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `config.ts`, `types.ts` | The `messaging` sections (the channels are a record of objects) and the shared types                       |
| `channel/`              | `ChannelRegistry` (the drivers, the token providers), `MemoryMessageChannel` and its `memoryMailbox`, the `email` and `sms` drivers |
| `service/`              | `MessagingService` (the reads on demand, sending), `MessageSender` (the `messaging-send` queue), `OutboundMessages` (their stored records) and `message-handlers.ts` (`onMessage`, the filters) |
| `inbox/`                | `MessagingInbox` (receiving, storing and handing out) and `MessagingStore` (its tables)                    |
| `resources/`            | The `InboundMessage`, `InboundMessageDelivery`, `MessageCursor` and `OutboundMessage` models, their policies denying all |
| `maintenance/`          | `messagingPoll`, `messagingRedeliver`, `messagingRetention` and `messagingSentHistoryRetention`            |
| `web/`                  | The webhook routes, `GET|POST /messaging/webhooks/:channel`                                                |
| `tasks/`                | `messaging-sync` and `messaging-replay`                                                                    |
| `utils/`                | The mapping of a message to its record and back, the telemetry of the module                               |

- **The contract** (`MessageChannel` of `packages/common/infrastructure/message-channel.ts`): a driver declares its
  `capabilities` (`fetch`, `poll`, `watch`, `webhook`, `acknowledge`, `send`) and implements only their methods, the others
  rejecting with `MESSAGING_CAPABILITY_UNSUPPORTED` from the base class. A driver maps what it receives to the
  normalized `InboundMessage`, and `pull(cursor)` returns the messages after an opaque cursor, oldest first, so the
  module never knows the IDs of a provider.
- **The inbox** (`MessagingInbox`) is defined with `requires: [Database]` and reached by name
  (`inject('MessagingInbox', false)`), so the module works without `@appweaver/data`, where only the reads on demand
  are left. A sync of a channel pulls from the cursor of its `MessageCursor`, stores the messages at least one
  listener takes (`InboundMessage`, unique by `channel` and `providerMessageId`) with a delivery per listener, moves
  the cursor by compare-and-set in the same transaction, and only then acknowledges them at the provider in one call
  (`afterReceive`). The texts of a record are cut to their columns, since a message that cannot be stored would keep
  its channel from every message after it. The syncs of a channel are coalesced in a process and serialized between the instances by the
  `messaging:sync:<channel>` lock of `Memory`; a lost race loses the compare-and-set and stores nothing.
- **Receiving**: `receive` of a channel resolves to `watch`, `poll`, `webhook` or `none` by the capabilities of its
  driver. A watched channel calls a sync on every change, `messagingPoll` syncs the polled and the watched ones, and
  the webhook route hands the messages of `handleWebhook` to the same storing, answering with the response of the
  driver only once they are stored.
- **Delivery**: a `queue` delivery is a job of the `messaging` queue (or of the queue of its listener) holding the ID of
  the delivery alone, a `direct` one a promise chain per listener in the receiving process. Both take the delivery
  first, by its lease (`leasedUntil`, a compare-and-set of `lease-util.ts` of `@appweaver/core/internal`, renewed while
  the handler runs), then run the handler and mark it, so a delivery handed out twice never runs in two workers at once;
  `messagingRedeliver` hands out the pending ones no worker holds after a minute, i.e. the ones of a process that
  stopped or of a queue that lost its jobs, so a delivery is at-least-once and a handler idempotent. A stopping instance
  finishes its running handlers and leaves the waiting `direct` ones to the next start. After its attempts a delivery is
  `failed`, which `messaging-replay` resets.
- **Sending** (`MessageSender`, a plain class the service creates): a message is prepared before it is queued (its
  templates rendered, its channel and the `send` capability of the driver checked, the message checked by the
  `validate` of the driver, the content of its files turned into `base64`), so a call fails at once for what the
  application got wrong, and the job of the `messaging-send`
  queue carries only what the driver sends. The worker calls `driver.send` in a `messaging send` span, wrapping any
  error that is not a `MessagingError` into `MESSAGING_SEND_FAILED`; `sendAndWait` waits with `JobResults` of core,
  like `EmailService` and `SmsService`, and without a queue provider the message is sent in the call. A message of a
  channel with `storeSent` (or with its own `store`) gets the ID of its `OutboundMessage` record when it is prepared,
  carried by its job, and the record is written by whoever sends it (`OutboundMessages`): created with the outcome of the
  first attempt (`sent`, `retrying` or `failed`), updated by the later ones, and `failed` by the failure handler of
  the queue once no attempt is left. Nothing is written by the code queueing the message, since the worker runs
  outside its database transaction and would not see a record of it; a message sent without a queue inside a
  transaction is stored once the transaction ended. Storing never fails a send, and `messagingSentHistoryRetention`
  deletes the records by the age and the number its channel keeps. The `email` and `sms` drivers
  (`EmailMessageChannel`, `SmsMessageChannel`) only send, through the `Mailer` and the `SmsSender`, and their channels
  exist without config while those providers are defined, so the three kinds of messages share the interface without
  the module owning a second SMTP or Twilio client.
- **Attachments** are stored as their description. Their content is read from the provider by
  `MessagingService.attachment`, so a message never carries megabytes through the queue.

### `packages/imap`

The `imap` channel driver (`@appweaver/imap`) on `imapflow`, emails parsed by `postal-mime` (`utils/parse-email.ts`).
The ID of a message is `<uidValidity>:<uid>` and the cursor the same pair: a mailbox created again (another
`uidValidity`) restarts the cursor at its newest email, logged as a warning. Every call opens a connection of its own
and closes it (`session`), and `watch` keeps one in IDLE, reconnecting with a doubling delay and reporting a change
after each reconnect, since emails may have arrived meanwhile. A search by date is by day in IMAP, so `list` searches
a day wider on both sides and filters by the exact time. The tests run on `test/fixtures/fake-imap.ts`, a fake
`imapflow` over an in-memory mailbox.

### The Twilio channel

`TwilioChannel` of `@appweaver/twilio` receives by the messaging webhook of a number, validated with
`validateRequest` of the SDK against the public URL of the route, and reads the Messages resource for `fetch` and
`poll`. Twilio dates have a precision of a second, so the cursor of `pull` is the second of the last message with the
IDs already returned for it: it grows with the messages of one second, so the `cursor` of `MessageCursor` is a column
in the text type of the database. The prefix of an address (`whatsapp:`, `messenger:`) is the kind of a received message,
and `send` creates a message of the Messages resource, a recipient without a prefix taking the one of the sender,
so one driver sends SMS, MMS, WhatsApp and Messenger messages.

## `packages/testing`

`@appweaver/testing` holds the test helpers of the packages and their modules: `resetContext` (clears the application
context between tests), `linkModels` (links the models defined in a test), `createDatabaseStub` (records the queries of
a stubbed Prisma client), `prismaError` and `sourceLoggerNames` (the `createLogger` names of a source directory, the
`loggers` of a manifest are checked against), `cliConventionViolations` (the violations of the CLI conventions by a
Commander program, see **CLI conventions**), `recordTelemetry` (an in-memory OpenTelemetry SDK, reading the spans
and the metrics a test records) and `createMcpClient` (a client of the MCP server through `inject`). The tests of `data`, `web` and the drivers import them from
`@appweaver/testing`, and the other packages by their names (`@appweaver/core`, `@appweaver/data`), never by a relative
path into another package. Jest maps every `@appweaver/*` import to the sources of its package (`moduleNameMapper` of
`jest.config.json`), so the tests need no build and share one instance of each module.

The contract suites of `contracts/` test a driver against the behavior every driver of its contract shares:
`testMemoryContract`, `testStorageContract`, `testQueueContract`, `testSchedulerContract`, `testMailerContract`,
`testSmsContract`, `testPubSubContract`, `testTimeSeriesContract`, `testAiDriverContract`,
`testPaymentGatewayContract`, `testBlockchainDriverContract` and `testMessageChannelContract`, each called as `(name, () => driver)` at the top level of a test
file. They use the `describe`, `test`, `beforeEach`, `afterEach` and `expect` globals, so they run under Jest, Vitest
and Bun, and create a fresh driver for every test.
`InMemory`, `RedisMemory` (on `ioredis-mock`, which runs its Lua scripts), `MemoryPubSub`, `RedisPubSub` (on
`ioredis-mock`), `FilesystemStorage`, `S3Storage` (on a fake S3 server), `MemoryQueue`,
`JsonMailer`, `SmtpMailer` (on a mocked transport), `JsonSms`, `TwilioSms` (on a mocked `fetch`), `MockAiDriver`,
`OpenAiDriver` (on a fake OpenAI-compatible server behind a mocked `fetch`), `FakePaymentGateway`,
`MockBlockchainDriver`, `EthereumDriver` (on a mocked `fetch`), `MemoryMessageChannel`, `ImapChannel` (on a fake `imapflow`),
`TwilioChannel` (on a mocked `fetch`), `CronScheduler`,
`MemoryTimeSeries`, `DatabaseTimeSeries` and `TimescaleTimeSeries` (on SQLite, and on the databases of
`TIMESERIES_TEST_POSTGRES_URL`, `TIMESERIES_TEST_MYSQL_URL`,
`TIMESERIES_TEST_SQLSERVER_URL` and `TIMESERIES_TEST_TIMESCALE_URL` when set) run them, and so does the test of a driver
package scaffolded with `npm create @appweaver module`. A change of a contract's shared behavior goes into its suite,
so every driver is held to it.

The test of the `postgis` engine of the spatial fields also runs on a real PostGIS database when `SPATIAL_TEST_POSTGIS_URL`
is set, the test of the aggregate statement on the databases of `AGGREGATE_TEST_POSTGRES_URL`, `AGGREGATE_TEST_MYSQL_URL`
and `AGGREGATE_TEST_SQLSERVER_URL`, the one of the full-text search on those of `FULLTEXT_TEST_POSTGRES_URL`,
`FULLTEXT_TEST_MYSQL_URL` and `FULLTEXT_TEST_SQLSERVER_URL` (a SQL Server with the Full-Text Search feature), and the
lock of the SQL migrations on those of `SQL_MIGRATION_TEST_POSTGRES_URL`, `SQL_MIGRATION_TEST_MYSQL_URL` and
`SQL_MIGRATION_TEST_SQLSERVER_URL`.

## `packages/cli`

The `weaver` CLI tool. Entry point: `weaver.ts` → compiled to `dist/weaver.js`.

It needs only `@appweaver/core`. `@appweaver/data` and `@appweaver/web` are optional peer dependencies, loaded lazily by
the commands needing them (`importPackage` of `utils/package-util.ts`): `generate`, `test setup`, `seed`,
`migrate` and `migration check` need data, `openapi` needs web. Without the package, they exit with
`weaver <command> needs the <package> package` (`openapi` with a message naming the disabled `@appweaver/web` module).

See [cli.md](./cli.md) for the full command reference.

## `packages/client`

A type-safe HTTP client generator and runtime library for consuming Appweaver-compatible APIs. It consists of two parts:

- **Code generator** — reads an OpenAPI v3 schema (JSON or YAML, from a file or URL) and emits typed TypeScript
  interfaces and a client class tailored to the API's resources, auth, account, health, and file routes.
- **Runtime library** — provides `FetchClient` and a set of module clients (`ResourceClient`, `AuthClient`,
  `AccountClient`, `TwoFactorClient`, `PaymentsClient`, `HealthClient`, `FilesClient`) that send through `HttpClient`,
  with built-in authentication strategies (JWT Bearer, API key, HTTP Basic), timeout handling, and middleware support. `RealtimeClient` is the WebSocket or SSE
  connection of `@appweaver/realtime`, typed by its channels, resource events and actions.

The package exposes a `weaver-client` CLI binary. See [cli.md](./cli.md#weaver-client) for the full command reference.

**Key source locations:**

| Path                            | Purpose                                                              |
| ------------------------------- | -------------------------------------------------------------------- |
| `weaver-client.ts`              | CLI entry point                                                      |
| `commands/generate-command.ts`  | `generate` command — schema I/O and file writing                     |
| `generators/generate-types.ts`  | OpenAPI → TypeScript type definitions, from the parts of `types/`    |
| `generators/types/`             | The type generator, see below                                        |
| `generators/generate-client.ts` | OpenAPI → typed client class                                         |
| `utils/hoist-util.ts`           | Hoists the schemas a document repeats inline into shared definitions |
| `clients/http-client.ts`        | `HttpClient`: writes requests, runs middlewares, reads responses       |
| `types/http.ts`                 | The types of requests and responses, from the generated `paths`       |
| `clients/fetch-client.ts`       | `FetchClient` base class with auth/middleware                        |
| `clients/modules/`              | `ResourceClient`, `AuthClient`, `AccountClient`, `RealtimeClient`... |
| `utils/realtime-util.ts`        | Reads the `x-appweaver-realtime` extension                           |
| `errors/client-error.ts`        | `ClientError` with the HTTP status, error code and problem details   |
| `constants.ts`                  | OpenAPI extension keys and operation/type mapping tables             |

The runtime library has no dependencies: it runs on the global `fetch`, `Request`, `Response` and `Headers`.

The types are generated without the TypeScript compiler. `generateTypes` first rewrites the document
(`normalizeNullTypes`, `hoistSharedTypes`), then converts it with the parts of
`generators/types/`, which build a tree of `TypeNode`s and print it once, never editing printed text:

- `type-node.ts`: the `TypeNode` model, its constructors (`union` and `intersection` simplify what they are given) and
  the printer. The raw output is formatted by Prettier in `generate-command.ts`; `inline` decides what it keeps on one
  line.
- `type-registry.ts`: `TypeRegistry` gives every name once, before the types refer to it: the schemas named after their
  title, the enums after the path of their schema, the helpers when first used.
- `schema-converter.ts`: `SchemaConverter`, a JSON Schema of OpenAPI 3.0 or 3.1 → `TypeNode`, and its doc comments.
- `route-types.ts`: `RouteConverter`, the paths, the components, the response helpers and the shared error responses.
- `derived-types.ts`: the types of a resource written as a derivation of another one (`Partial<PostCreate>`).
- `module-types.ts`: the types of the module clients (`AuthModuleType`, `PostResourceModuleType`, `RealtimeModuleType`).

---

## `packages/create`

The `@appweaver/create` package is the scaffolding tool that generates new Appweaver applications and module packages.
It exposes the **`create-appweaver`** CLI binary (entry point `create.ts`), run as `npm create @appweaver <name>` or
`npx @appweaver/create <name>`, and as `npm create @appweaver module <package>` for a module package.

**Runtime**: `--runtime <name>` (`node`, `bun`) selects the runtime of the project, and with it its package manager
(npm or Bun). Without it, `detectRuntime` of `utils/runtime-util.ts` takes the one the command is run with: `bun` when
`npm_config_user_agent` starts with `bun/` or the process is Bun itself (`process.versions.bun`), `node` otherwise.
The user agent is the signal of `bun create` and `bunx`, which start the binary in Node (its shebang) whenever Node
is installed. A detected Bun runtime is printed, with the `--runtime node` that overrides it. The tests of the CLI
set the user agent themselves, so they pass under any package manager.

A generated project starts from the base template (`templates/base/`), a minimal application of the core module, and
adds the optional modules selected: the default ones (`defaultModules` of `scaffold/modules.ts`, `data` and `web`)
with the `--add <modules...>` ones, or every module with `--all`, minus the `--exclude <modules...>` ones, which leave
out the default modules too, with or without `--all` (`--exclude data web` for the core application alone). The
modules are `data`, `web` (requires `data`), `redis`, `queue` (requires `redis`), `scheduler`, `mailer`, `sms`, `s3`,
`payments` (requires `data`), `blockchain`, `templates`, `locales`, `timeseries` (requires `data`), `telemetry`, `realtime` (requires `web`), `ai`, `mcp` (requires
`web`), `docker`, `kubernetes` (requires `docker`) and `release` (requires `docker`). The base project depends only on
`@appweaver/cli`, `common`, `core` and TypeBox, and a module
adds its packages: `@appweaver/data`, `@appweaver/sharp`, Prisma and the driver adapter of `--database` (`data`, its
`projectPackages`), `@appweaver/web` (`web`), `@appweaver/redis` (`redis`), `@appweaver/bullmq` (`queue`),
`@appweaver/cron` (`scheduler`), `@appweaver/nodemailer` (`mailer`), `@appweaver/twilio` (`sms`, with the `json`
sender in dev and test and the Twilio keys of `.env`), `@appweaver/s3` (`s3`, with the `local` storage in dev and test
and the bucket keys of `.env`), `@appweaver/payments` and `@appweaver/stripe` (`payments`, with the
Stripe keys of `.env`, the built-in `fake` gateway while they are empty and in test), `@appweaver/blockchain` and
`@appweaver/ethereum` (`blockchain`, with the empty RPC URL and wallet key of `.env`, the built-in `mock` network while
they are empty, and the `mock` network and wallet as the defaults of the test environment; its `migrates` applies only
with `data`, its `migratesWith`, and the wallet sign-in is not scaffolded), `@appweaver/messaging` and `@appweaver/imap`
(`messaging`, with the empty mailbox keys of `.env`, the built-in `memory` channel while they are empty, and
`receiveEnabled: false` in the test environment; its `migrates` applies only with `data` too), `@appweaver/handlebars` (`templates`), `@appweaver/realtime` (`realtime`),
`@appweaver/ai` and `@appweaver/openai` (`ai`, a local Ollama endpoint and the `mock` model in test), `@appweaver/mcp` (`mcp`) and
`@appweaver/opentelemetry` (`telemetry`, with the OTLP endpoint and telemetry off in test), every
`@appweaver/*` package at the framework version, the version of `@appweaver/create` (`scaffold/package-versions.ts`).
`--database`, `--host` and `--port` configure `data` and `web` only (`ProjectContext`), and `weaver module add` takes
`--database` for `data`, and both take `--release-platform` for `release`. The `User` auth model and its admin seeder come with `web`, which brings the authentication, so
a project with `data` alone has no auth model. A module sets values in the other JSON files of the project with its
`jsonFiles` (the
`package.json` scripts of `data` and the `allowScripts` of its SQLite adapter on Node, the Jest e2e `globalSetup` and
`maxWorkers`, kept sorted like the template's `allowScripts`), and a module file at the path of a base file replaces it
while unchanged, restored on removal (the `/api` e2e test of `web`). The scaffolding engine lives in `scaffold/` and is
exported as `@appweaver/create/scaffold`, which `weaver module add|remove` of `packages/cli` uses on an existing
project, so both apply the same templates. `@appweaver/cli` depends on `@appweaver/create` at its exact version
(`tools/copy-packages.js` pins the `@appweaver/*` dependencies of the published manifests).

| Path                                | Purpose                                                                                                                                                  |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create.ts`                         | CLI entry point: the project program (options, module selection, agent files, installation) and the `module` program                                     |
| `scaffold/create-module-package.ts` | `createModulePackage` and `moduleShortName`, a module package from `templates/module-package/`                                                           |
| `scaffold/modules.ts`               | The module catalog: packages, requirements, config values when enabled / disabled                                                                        |
| `scaffold/config-file.ts`           | Finds and reads `appweaver.json` or `appweaver.yml`, and sets the values of the YAML one, keeping its comments                                           |
| `scaffold/apply-modules.ts`         | `enableModules` / `disableModules`, and the integrations between two modules                                                                             |
| `scaffold/create-project.ts`        | The base template, the disabled modules' config, then `enableModules`                                                                                    |
| `scaffold/load-project.ts`          | Reads an existing project and its enabled modules (from its packages or marker files)                                                                    |
| `scaffold/project-files.ts`         | `ProjectFiles`, staging the writes and deletions until `commit` (dry runs print them)                                                                    |
| `scaffold/compose-util.ts`          | Adds and removes the Redis service of `docker-compose.yml` with the `yaml` document API                                                                  |
| `scaffold/chart-util.ts`            | `chartState`, what a set of modules puts into `chart/values.yaml`, and `syncChartValues`, moving the file from one state to another                      |
| `scaffold/release-config.ts`        | The release platforms: the plugin and the pipeline file of each, the semantic-release versions, the guidelines section and the next steps               |
| `templates/base/`                   | The minimal core application every module is added to                                                                                                    |
| `templates/modules/<name>/`         | The files of a module, deleted when it is removed                                                                                                        |
| `templates/modules/<a>+<b>/`        | The files of two modules enabled together (`mailer+templates`, `sms+templates` and `web+templates` hold the account templates and the hosted auth pages) |
| `templates/translations/en.json`    | The English texts of the scaffolded templates, merged into `locales/en.json` with the mailer                                                             |
| `templates/module-package/`         | The files of every module package (`common/`), and those of each contract (`storage/`, `mailer/`, `sms/`, `none/`)                                       |

**Module packages**: `create-appweaver module <package> [description] [--contract storage|mailer|sms|none] [-o dir]`
(selected by `module` as the first argument) creates a package in `-o` (by default the package name without its scope)
from `templates/module-package/common/` and the directory of its contract:

- `package.json` with the `appweaver.module` field (`./dist/module.js`) and the keyword `appweaver-module`,
  `@appweaver/common`, `@appweaver/core` and TypeBox as peer dependencies, `@appweaver/testing` and the test tooling
  (the `scaffoldDependencies` versions) as dev dependencies
- `src/module.ts` (the manifest, with the framework range), `src/config.ts` (its section) and `src/index.ts`
- for a driver, the class `<Name>Storage` (`src/storage.ts`), `<Name>Mailer` (`src/mailer.ts`) or `<Name>Sms`
  (`src/sms.ts`), a working in-memory stub, and a test running the contract suite of `@appweaver/testing`; for a
  feature module (`none`, the default), `src/main.ts` and a test checking the `loggers` of its manifest
- `tsconfig.json`, `tsconfig.build.json`, `jest.config.json`, `.gitignore` (the template is `gitignore`, since npm
  leaves the `.gitignore` files out of a published package) and `README.md`

The short name (`moduleShortName`) strips the scope and the `appweaver-` prefix (`@acme/appweaver-gcs` → `gcs`) and is
the provider name. The config section is `<contract>.<name>` for a driver (`storage.gcs`, `sms.vonage`), `<name>` for
a feature module, both in camelCase. Only `storage`, `mailer` and `sms` have a driver template, a driver of another
contract starts as a feature module. A new driver template is a directory of `templates/module-package/`, its contract
in `moduleContracts` and its class suffix in `classSuffixes` (`scaffold/create-module-package.ts`).

A template file can have runtime-specific variants:

- **`.tpl`** extension: Template files whose `{{VARIABLE}}`s are replaced (e.g., `index.ts.tpl` → `index.ts`).
- **`.node`** extension: Node.js-specific files that are only included when generating a project for the Node runtime.
- **`.bun`** extension: Bun-specific files that are only included when generating a project for the Bun runtime,
  replacing the file without the extension.

A module is defined by data (packages, config values) and its files, its edits of the base files are an integration of
the module alone in `apply-modules.ts` (the database password of `.env`, the SQLite rules of `.gitignore`, the Twilio, Stripe, blockchain and mailbox keys of `.env`), and anything
else it adds to another enabled module is an integration of the two (the database, Redis and
server parts of `docker-compose.yml`, the Dockerfile `COPY` blocks of public files, templates, locales and Prisma and
its `data` directory of SQLite, the database roles of `start.sh`, the `emails`, `sms` and `mcp` texts the mailer, the SMS and the MCP
modules merge into `locales/en.json`). The Helm chart of the `kubernetes` module follows the same rule with one
integration per module it reads (`chartModules`): the templates of `<module>+kubernetes/` (the service, the ingress
and the worker of `web`, the migrations job of `data`), and `chart/values.yaml`, which no integration edits by itself.
`chartState` returns the sections, the variables and the values of a set of enabled modules, and `syncChartValues`
moves the file from the state before a module was added or removed to the state after it, inserting each entry at
its place in a fixed order and setting a value only while the project has not changed it, so the file is the same in
whatever order the modules arrive and returns to the template once they are gone. What depends on several modules
is a matter of the state alone: the worker instances (`web` with `queue` or `scheduler`), the volumes (`data` without
`s3`, or SQLite), and with the volumes the init container applying the migrations instead of the hook job. The templates of Helm
keep their `{{ .Values.x }}` expressions, which the `{{UPPER_CASE}}` variables of the scaffold never match, and
`_helpers.tpl` is stored as `_helpers.tpl.tpl`, the scaffold removing one extension. `@appweaver/create` creates the base project with every module's disabled config,
then adds the selected modules exactly like `weaver module add`, so a test checks that a combination of modules
created, added one at a time, or removed from a full project gives the same files. It checks a fixed list of them, the
`combinations` of `apply-modules.test.ts`, since every combination doubles with each module: the base and the default
project, each module alone, the two modules of each integration, the groups sharing a file (the account texts, the
Docker files, the keys of `.env`) and every module. A new module is covered alone and with every other one, and a new
integration is added to the list. Keep any new module or integration reversible: removal deletes its files and
restores the config and packages.

The `release` module is `.releaserc.yml` (its marker) and the pipeline running it, on the platform of
`ProjectContext.releasePlatform` (`--release-platform`, `github` by default), which `loadProject` reads back from the
plugin publishing the releases in `.releaserc.yml`. The pipeline files (`releasePipelineFiles`) are written and removed
for their platform only, like the files of a single database, and the config file differs by the `RELEASE_RUNNER` and
`RELEASE_PLUGIN` variables of `releaseVariables`. The image is `$RELEASE_IMAGE`, set by each pipeline, so the config
names no platform variable. semantic-release runs with `npx` at the major versions of `releasePackages`, which the
pipeline templates repeat (a test compares them), tested together on a GitLab project: bump them together. The
integration of the module alone adds the "Commits and releases" section (`releaseGuidelines`) to the first of
`AGENTS.md` and `CLAUDE.md` the project has, and `create.ts` appends the same text to the guidelines file it writes
after the modules. The `docker` module carries what a release needs but does not depend on it: the `APP_VERSION` build
argument of the Dockerfiles (an empty one falls back to the `version` of `package.json`) and `.gitattributes`. A
scaffolded file a project shares with its own content (`keptWhenChanged`: `.gitattributes`, `.gitlab-ci.yml`) is kept
with a warning when it was changed, like the changed source files.

Templates and localization are scaffolded independently. Without `locales`, every `{{t "key"}}` of the scaffolded
templates is replaced with the English message of the key in `templates/translations/en.json`, using
`utils/translation-util.ts` (a plural becomes an `{{#if (eq count 1)}}` chain). Write the scaffolded templates with `t`
calls only, a test checks that
both variants render the same text.

The versions of every npm package a generated project installs (except the `@appweaver/*` packages, which follow the
CLI's own version) are kept in the `scaffoldDependencies` field of the **root** `package.json`, split into `companion`
(packages the framework uses as a peer: Prisma and its driver adapters, TypeBox, TypeScript) and `tooling`
(`@types/bun`, since the lint, format and test tools of a project are the dependencies of `@appweaver/tooling`, whose
versions equal the root ones). The base template receives them through the `{{DEPENDENCIES}}` and `{{DEV_DEPENDENCIES}}` variables, and
the modules write theirs into `package.json`, so bump versions there, not in the templates. Keep the versions equal
to the root `dependencies` and `devDependencies`, which a test checks. The libraries of the drivers (BullMQ, Cron,
Handlebars, IoRedis, Nodemailer, Sharp) are not among them, since they are dependencies of the driver packages. Its `overrides` group holds the patched versions of transitive dependencies (`effect` of Prisma's config, `mysql2` of the Prisma CLI) that the
data module writes into the `overrides` of a project's `package.json`; keep it equal to the root `overrides`, which a
test checks.

A package lists the root fields it needs in its own `rootFields` array (`cli` and `create` list
`scaffoldDependencies`). `tools/copy-packages.js` copies them into `dist/package.json` and strips `rootFields`, the same
way it handles `files`, so the published manifests carry them. Running from the sources, as the tests do,
`scaffold/package-versions.ts` reads the field from the root `package.json` instead. `weaver upgrade` reads it from the
target `@appweaver/cli` release in the registry.
