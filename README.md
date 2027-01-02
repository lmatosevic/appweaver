<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for quick scaffolding, extending, and shipping backends with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/@appweaver/core" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/core.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/@appweaver/core" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/core.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/core.svg" alt="Node Version" /></a>

</p>

## Description

Appweaver is a batteries-included framework built on top of [Fastify](https://fastify.dev) and
[Prisma](https://prisma.io), designed from the ground up to be developed with AI agents. Instead of writing backend
boilerplate from scratch, you describe resources using concise factory functions and let the framework handle routing,
validation, database, auth, migrations, so you can focus on business logic instead of boilerplate.

### Built for agents

- **80% fewer tokens** → Appweaver's conventions and factory API eliminate the boilerplate that dominates most backend
  codebases. Your agent reads and writes only the code that matters, not hundreds of lines of scaffolding.
- **Zero-code configuration** → every framework behavior like HTTP server, database, auth, queues, mailer, cache,
  storage is controlled through `appweaver.json` config files or environment variables. No code changes are needed to
  reconfigure the app for a different environment.
- **Agent-first conventions** → a consistent, predictable project structure means agents always know where to find and
  place code: models, services, routes, and policies each live in their own file under `src/resources/<name>/`.
- **Built-in skill files** → every scaffolded project ships with agent-readable skill files that give your agent harness
  a complete map of the framework's API, conventions, and CLI, which means no hallucination, and no trial-and-error.
- **Works with any agent harness** → Claude Code, Cursor, Codex, Copilot Workspace, or any coding assistant that can
  read project files. Point your agent at the skill files, and it has everything it needs to quickly build applications.

## Requirements

- Node >= 24.7 (or Bun >= 1.4)
- NPM >= 6

Optional:

- SQLite >= 3, PostgreSQL >= 15, MariaDB >= 10, or SQL Server >= 2022
- Redis >= 5

---

## Getting started

### 1. Scaffold a new project

Bootstrap the new application with the scaffolding tool, `@appweaver/create`:

```sh
npm create @appweaver MyApp "My awesome API" -- --database postgresql --add redis mailer docker
```

npm passes the options after `--` to the tool. `npx @appweaver/create MyApp ...` takes them directly, and a global
install (`npm install -g @appweaver/create`) runs it as `create-appweaver`. `bun create @appweaver MyApp ...` creates
a Bun project instead of a Node one, as does `--runtime bun` with npm.

This creates a `./my-app` directory, installs all dependencies, and runs the initial schema and type generation. The
project is a web API: the `data` (database) and `web` (HTTP server) modules are added by default to the minimal
application of `@appweaver/core`. Add more modules with `--add`, all of them with `--all`, or later with
`weaver module add`, and leave any out with `--exclude`, with or without `--all`: `--exclude web` for a database worker
without a server, `--exclude data web` for the core application alone.

Without the scaffolder, an API installs the runtime, the database and the server packages, and a driver package for
each library it uses (never the library itself):

```sh
npm install @appweaver/core @appweaver/common @appweaver/data @appweaver/web @appweaver/cli
npm install @prisma/client prisma typebox @prisma/adapter-pg  # the driver adapter of your database
npm install -D typescript
npm install @appweaver/redis @appweaver/bullmq @appweaver/nodemailer  # optional drivers
```

The driver adapters are `@prisma/adapter-pg` (PostgreSQL), `@prisma/adapter-mariadb` (MySQL / MariaDB),
`@prisma/adapter-better-sqlite3` (SQLite, `@prisma/adapter-libsql` on Bun) and `@prisma/adapter-mssql` (SQL Server).
`@appweaver/cli` and `prisma` are dependencies rather than dev dependencies, since a production image runs
`weaver start` and `weaver migrate`.

Common options:

| Flag                     | Description                                                                                                                            | Default      |
|--------------------------|----------------------------------------------------------------------------------------------------------------------------------------|--------------|
| `--add <modules...>`     | Added to the default ones: `redis`, `queue`, `scheduler`, `mailer`, `sms`, `s3`, `payments`, `blockchain`, `messaging`, `templates`, `locales`, `timeseries`, `telemetry`, `realtime`, `ai`, `mcp`, `docker`, `kubernetes`, `release` | `data web`   |
| `--all`                  | Add every module                                                                                                                       | false        |
| `--exclude <modules...>` | Modules to leave out of the default ones or of `--all`                                                                                 | none         |
| `-o, --output-dir <dir>` | Output directory (use ./ for current working directory)                                                                                | project name |
| `--database <type>`      | `sqlite`, `postgresql`, `mysql`, `sqlserver`, with the `data` module                                                                   | `sqlite`     |
| `--host <host>`          | Hostname or IP address the server of the `web` module binds to                                                                         | `0.0.0.0`    |
| `--port <port>`          | Port number the server of the `web` module listens on                                                                                  | `5000`       |
| `--runtime <name>`       | `node`, `bun`, the runtime of the application: Bun when run with Bun (`bun create @appweaver`, `bunx`), Node otherwise                 | detected     |
| `--release-platform <name>` | `github`, `gitlab`, `none`, the pipeline of the `release` module                                                                    | `github`     |
| `--yaml`                 | Write the config as `appweaver.yml` instead of `appweaver.json`                                                                        | JSON         |
| `--agent <agent>`        | The AI agent to configure the guidelines and skill files for                                                                           | `claude`     |
| `--no-install`           | Skip the installation of the dependencies                                                                                              | installs     |
| `-f, --force`            | Create the project in a directory that is not empty, overwriting its files                                                             | refused      |

`--force` also deletes the config file of the other format, since a project has only one: `appweaver.json` with `--yaml`,
`appweaver.yml` or `appweaver.yaml` without it.

### 2. Run the initial migration and seed

```sh
weaver migration new init
npm run seed
```

`create-appweaver` prints these as its next steps, and `weaver module add` and `remove` the migration of a module
changing the database.

### 3. Start the dev server

```sh
npm run dev           # watch mode, recompiles and restarts on changes
npm run start         # production
```

---

## Configuration

Appweaver is configured through the `appweaver.json` file at the project root. Its `config` holds the base
configuration, and its `environments` the overrides of each environment, merged over it based on `NODE_ENV`
(`development` resolves to `dev`, `production` or an unset `NODE_ENV` to `prod`):

```json
{
  "config": {
    "server": { "port": 5000 },
    "database": { "url": "file:./data/app.db" }
  },
  "environments": {
    "dev": { "log": { "level": "debug", "pretty": true } },
    "test": { "database": { "url": "file:./temp/test.db" } }
  }
}
```

An environment can also keep its overrides in a separate `appweaver.<env>.json` file (i.e. `appweaver.prod.json`
mounted into a container), under its `config` key, which is loaded over the matching `environments` section.

Each file can be YAML instead, `appweaver.yml` or `appweaver.<env>.yml`, with the same keys. A file in both formats fails
the startup.

Every option can also be set via an environment variable which useful for secrets and CI/CD. The full list of options
is documented in [`skill/references/configuration.md`](./skill/references/configuration.md) and available
in [appweaver.example.json](appweaver.example.json) or [.env.example](.env.example).

`weaver config schema` writes the JSON Schema of `appweaver.json` from the config sections of the enabled modules
(point its `$schema`, or the `# yaml-language-server: $schema=` comment of `appweaver.yml`, to
`./appweaver.schema.json`), `weaver config print` shows every value with its source and the
secrets hidden, and `weaver config check` validates them, i.e. with `NODE_ENV=prod` in CI.

---

## Skills for AI Agents

The `./skill` directory contains structured, agent-readable documentation that gives your AI coding assistant a
complete understanding of Appweaver's architecture, APIs, conventions, and CLI without burning tokens re-reading
source code on every task.

### How it works

When you scaffold a new project with `@appweaver/create`, the generated `AGENTS.md` (or `CLAUDE.md`) at the project
root automatically references the skill files. Any agent harness that supports project-level instruction files (Claude
Code, Cursor, Codex, etc.) will load these as context, giving the agent accurate, up-to-date guidance.

### Skill file index

The `./skill` directory, published as the `@appweaver/skill` package, holds the files any agent loads to use Appweaver
as a development framework:

- [`skill/SKILL.md`](./skill/SKILL.md) – the index the agent loads first: the workflow, the rules, and the reference to
  read for each task.
- [`skill/GUIDELINES.md`](./skill/GUIDELINES.md) – the compact walkthrough of a project: its structure, the resources,
  the custom routes, the injection, the seeders and the tests.
- [`skill/references/`](./skill/references) – the complete reference of every module, read one at a time when the task
  needs it.

### Keeping skill files up to date

After upgrading Appweaver packages in a project, skill files are refreshed automatically:

```sh
weaver upgrade    # upgrades packages and refreshes agent skill files
```

Upgrading a project from 2.x to 3.0 is a migration of its code and config, which the
[migration guide](https://docs.appweaver.co/v2/help/migrating-to-v3/) lists change by change.

---

## Building a resource

A resource is the core building block of an Appweaver API. Create four files under `src/resources/<name>/`:

**model.ts** – defines database fields, relations, files, and I/O restrictions:

```ts
import { createModel } from '@appweaver/data';

export default createModel({
  name: 'Post',
  scalars: {
    title: { type: 'string', minLength: 1, maxLength: 200 },
    slug: { type: 'string', unique: true },
    body: { type: 'string' },
    views: { type: 'int', minimum: 0 },
    status: { type: 'enum', values: ['Draft', 'Published', 'Archived'], default: 'Draft' },
    published: { type: 'boolean', default: false }
  },
  relations: {
    author: { model: 'User', type: 'manyToOne', mappedBy: 'posts', required: false }
  },
  files: {
    gallery: { array: true, mimeType: 'image/*', maxSize: '5 MB', maxCount: 25 }
  },
  index: ['slug']
});
```

**service.ts** – business logic and lifecycle hooks:

```ts
import { createService } from '@appweaver/data';

export default createService({
  modelName: 'Post',
  afterCreate: (post) => console.log('created:', post.id)
});
```

**routes.ts** – which CRUD endpoints to expose and their auth/cache settings:

```ts
import { createRoutes } from '@appweaver/web';

export default createRoutes({
  modelName: 'Post',
  actions: ['find', 'query', 'create', 'update', 'replace'], // no delete route
  find: { roles: ['Admin', 'User'] },
  query: { cache: { ttl: 5000 } },
  create: { permissions: ['post:create'] }
});
```

**policy.ts** – row-level access control (the user is `null` for an unauthenticated request):

```ts
import { createPolicy } from '@appweaver/data';

export default createPolicy({
  modelName: 'Post',
  readRestrictions: (user) => (user ? { author: { id: user.id } } : { published: true })
});
```

After any model change, regenerate types and Prisma schema:

```sh
weaver generate  # generates types and Prisma schema
```

When ready, generate a migration file and apply it to the database:

```sh
weaver migration new <describe_the_change>  # creates a new migration file
weaver migrate                              # apply new database migration
```

---

## Packages

### `@appweaver/core`

The runtime of every application, with neither a server nor a database: the modules, the lifecycle, dependency
injection, the auth user context, and the in-process drivers (memory, cache, queue, events, local file storage, the
`json` mailer and SMS sender, the `memory` time series), with the email, SMS, locale, health and time series services,
and the `weaver run` tasks (`createTask`).

```ts
import { createApp } from '@appweaver/core';

// Bootstrap the application
createApp().catch(console.error);
```

The application is assembled from modules: core, the npm packages declaring an `appweaver.module` field (the
`@appweaver/*` packages below among them), and the local `src/modules/*/module.ts`. A package module is enabled by
being a dependency of the project, and a driver is selected by its `provider` key (`auto` by default). See
[`skill/references/modules.md`](./skill/references/modules.md).

### `@appweaver/data`

The database module, built on Prisma: the factory functions of the resources (`createModel`, `createService`,
`createPolicy`), the resource services, the auth data model (`createAuthModel`, `createAuthService`, roles,
permissions, API keys), `FileService`, the seeders, the CSV export, the `database` and `timescale` (TimescaleDB)
stores of the time series fields (`series`) of the models, and their spatial fields (`spatial`), queried with PostGIS on
PostgreSQL.

Only the model is required: a service needs the model, routes need the service, and an optional policy needs only
the model. Define each in its own file under `src/resources/<name>/` and the framework autoloads them on startup. They
can also be created and exported from a single file.

### `@appweaver/web`

The HTTP module, built on Fastify: the server, the resource routes (`createRoutes`) with their response cache and the
time series routes, custom routes and plugins (`registerRoute`, `registerPlugin`), JWT, API key, Basic and OAuth2
authentication, the account routes (email and phone verification, password reset), two-factor authentication by
email, SMS or an authenticator app, the RFC 9457 problem details and Swagger. It requires `@appweaver/data`, and an
application without a server leaves it out.

### Drivers

One package per library or service, each carrying the library as a dependency and enabled by installing it:

| Package                    | Provides                                                                 |
|----------------------------|--------------------------------------------------------------------------|
| `@appweaver/redis`         | The `redis` memory (ioredis), also the store of the cache and rate limit |
| `@appweaver/bullmq`        | The `bullmq` queue, requires `@appweaver/redis`                          |
| `@appweaver/cron`          | The `cron` scheduler                                                     |
| `@appweaver/nodemailer`    | The `smtp` mailer                                                        |
| `@appweaver/twilio`        | The `twilio` SMS sender and received SMS channel, on the Twilio SDK      |
| `@appweaver/realtime`      | Channels, resource events and actions over WebSocket and SSE             |
| `@appweaver/ai`            | `AiService`: LLM calls, streams, objects, tools, embeddings, the queue    |
| `@appweaver/mcp`           | The MCP server of the AI agents: resource actions and custom tools       |
| `@appweaver/openai`        | The `openai` AI driver of OpenAI and every compatible server (Ollama...)  |
| `@appweaver/payments`      | One-time and recurring payments, webhooks, refunds and payment emails    |
| `@appweaver/stripe`        | The `stripe` payment gateway of `@appweaver/payments`, on the Stripe SDK |
| `@appweaver/blockchain`    | Blockchain transfers, smart contracts, events, signing, wallet sign-in   |
| `@appweaver/ethereum`      | The `ethereum` driver of `@appweaver/blockchain` for EVM chains, on viem |
| `@appweaver/messaging`     | Received emails and messages, and sending on any channel through the queue |
| `@appweaver/imap`          | The `imap` channel of `@appweaver/messaging`, on ImapFlow                |
| `@appweaver/opentelemetry` | The OpenTelemetry SDK exporting the traces, metrics and logs over OTLP   |
| `@appweaver/handlebars`    | The `handlebars` template engine                                         |
| `@appweaver/sharp`         | The `sharp` image processor of the uploads                               |
| `@appweaver/ffmpeg`        | The `ffmpeg` audio and video processors of the uploads                   |
| `@appweaver/s3`            | The `s3` file storage in a bucket of S3, R2, SeaweedFS and the like      |

### `@appweaver/testing`

The test helpers of the packages and their modules: `resetContext`, `linkModels` and `createDatabaseStub`, and the
contract suites testing a driver against its contract (`testStorageContract('GcsStorage', () => new GcsStorage())`,
also for `Memory`, `Queue`, `Scheduler`, `Mailer`, `SmsSender` and `TimeSeries`), under Jest, Vitest or Bun.

### `@appweaver/common`

Shared utilities, configuration loader, logger, and base TypeScript types used by all other packages. You generally
consume this indirectly, but it also exports the `config` object and the `logger` instance for use in your application
code.

```ts
import { config, logger, randomString } from '@appweaver/common';
```

### `@appweaver/cli` (`weaver`)

The `weaver` CLI drives the entire developer workflow.

```sh
weaver build                      # compile TypeScript
weaver start --watch              # dev server with hot reload
weaver generate                   # generate types + Prisma schema from models
weaver migration check            # check whether the models need a new migration
weaver migration new <name>       # create a new database migration
weaver migrate                    # apply pending migrations (--dry-run prints them and their SQL)
weaver seed                       # seed the database (--dry-run lists the pending seeders)
weaver migration verify           # check a fresh deployment: every migration and seeder on an empty database
weaver openapi                    # export OpenAPI spec to openapi.json
weaver run reports:daily          # run a one-shot task of src/tasks/ by its name (weaver run lists them)
weaver module add redis docker    # add modules to the project (list, add, remove)
weaver module add appweaver-gcs   # install a module package, print its providers
weaver module new audit-log       # create a local module in src/modules/audit-log/
weaver config check               # validate the config of every enabled module (schema, print)
weaver upgrade                    # upgrade all @appweaver/* packages and skill files
```

### `@appweaver/client` (`weaver-client`)

A type-safe HTTP client generator. Reads your OpenAPI spec and emits typed TypeScript interfaces and a client class with
built-in JWT, API key, and HTTP Basic auth support.

```sh
# generate OpenAPI specification from the current project
weaver openapi --output-path ./openapi.json

# generate a typed client class for interacting with the API
weaver-client generate ./openapi.json --output-path ./src/generated/client.ts
```

```ts
import { createClient } from './src/generated/client';

const client = createClient({ baseUrl: 'http://localhost:5000', auth: { apiKey: 'myApiKey' } });

// Create a new user
const user = await client.user.create({ name: 'Jane Doe', email: 'jane@example.com', password: 'secret' });

// Find the user by ID
const foundUser = await client.user.find(user.id);

// Upload an avatar for the user
const avatar = await client.user.uploadFiles(user.id, { avatar: file });

// Get the public avatar file and transform it to base64
const avatarFile = await client.files.public(avatar.url);
const avatarData = await avatarFile.base64();

// Delete the user
await client.user.delete(user.id);
```

`--framework angular` generates the client for Angular's `HttpClient`, returning observables, and `--framework react`
adds the provider, the hooks and the typed query and mutation options of the client for TanStack Query:

```tsx
const api = useApi();
const user = useQuery(api.user.find.queryOptions(id));
const create = useMutation(api.user.create.mutationOptions());
```

### `@appweaver/create` (`create-appweaver`)

Project scaffolding tool. Generates a complete Appweaver application from a template with support for Node and Bun
runtimes, multiple databases, and optional modules (Redis, queue, scheduler, mailer, SMS, templates, locales, time
series, Docker, releases), which `weaver module add` and `weaver module remove` manage later from the same templates. It also
creates module packages, a storage, mailer or SMS driver (i.e. for GCS, Postmark or Vonage) with its contract test, or a
feature module, ready to publish.

```sh
npm create @appweaver <name> [description] -- [options]
npm create @appweaver module <package> [description] -- [--contract storage|mailer|sms|none] [-o dir] [-f]
```

---

## Contributing

### Building the project

The project is a TypeScript monorepo. Install dependencies and build all packages with:

```sh
npm install
npm run build
```

`npm run build` performs three steps: removes `dist/` folders from all packages, runs `tsc -b` to compile everything,
then copies the built packages into `node_modules/@appweaver` so packages can reference each other locally. Rerun it
after changing a package that other packages or the samples use.

### Testing

Run the full test suite with:

```sh
npm run test
```

It fails below 80% of the branches covered. Jest maps every `@appweaver/*` import to the sources of its package, so
the tests need no build. A test also checks `appweaver.example.json`, `.env.example` and the
[configuration reference](./skill/references/configuration.md) against the config sections of every module, so a new
or changed config key is added to all three.

### Releasing

Releases are automated via **semantic-release** using conventional commits. To make a new release, run the `Release`
workflow from the Actions page of GitHub, on `main`.

This will: run every check of the CI, build all packages, determine the next version from commit messages (`fix:` →
patch, `feat:` → minor, `feat!:` / `BREAKING CHANGE` → major), generate a changelog, bump versions across all
`package.json` files, push the release commit and tag, and publish each package to npm.

The packages are published with npm trusted publishing (OIDC), or staged for an approval with 2FA when the `stage` input
is checked. See [Releasing new versions](./docs/contributing/releasing.md) for the details, the first release of a new
package and the recovery of a failed release.

---

## License

Appweaver is [MIT licensed](LICENSE).
