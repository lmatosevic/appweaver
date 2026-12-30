# Sample applications

The samples of `samples/`, what each one shows and how to run them.

## `samples/cms-api`

A reference CMS (Content Management System) API that demonstrates how to build a complete application with Appweaver. It
includes user authentication, posts with file uploads (images resized, a narration and a video transcoded by the
FFmpeg of the machine, their uploads kept), role-based authorization, scheduled jobs, custom routes, plugins,
the localized templates of its `templates/` and `locales/` directories (an HTML page, an XML export and an email), and
the MCP server of `@appweaver/mcp` exposing the posts, comments, categories and tags to AI agents.

### Model definitions and code generation

Resource models live in `src/resources/<name>/model.ts`. Each model defines its fields (scalars), relations, file
uploads, virtual fields, and input restrictions using factory functions (`createModel`, `createAuthModel`).

After **any change** to a model file, you must regenerate the TypeScript types and Prisma schema:

```bash
# Generate types (src/types/generated.ts) and Prisma schema (database/schema.prisma)
weaver generate          # or: npm run generate

# Create a migration for the schema change
weaver migration new <name_of_change>   # e.g. new add_category_to_post
```

The two-step workflow is:

1. **`weaver generate`** — reads all `model.ts` files, emits `src/types/generated.ts` and `database/schema.prisma`, then
   runs `prisma generate` to produce the Prisma client in `database/client/`.
2. **`weaver migration new <name>`** — creates a new SQL migration in `database/migrations/` and applies it to the dev
   database.

To apply pending migrations in production or CI (without creating new ones), use:

```bash
weaver migrate            # or: npm run migrate
```

### Starting the application

```bash
# Production mode (requires a prior build)
weaver build              # or: npm run build
weaver start              # or: npm run start

# Development mode (watches for changes, recompiles and restarts automatically)
weaver start --watch      # or: npm run dev
```

- **`weaver start`** runs `node ./dist/src/main.js`.
- **`weaver start --watch`** runs `tsc --watch` to recompile on file changes, replaces the path aliases with relative paths, and
  restarts the server on each successful build, and on each change of a file in `templates/` or `locales/`.

### Environment-based configuration

Configuration is loaded from the `appweaver.json` file in the project root. The framework loads its **base** `config`
and then deep-merges the **environment-specific** overrides chosen by the `NODE_ENV` environment variable, from lowest
to highest precedence:

| Source                                  | Loaded when                                                 |
|-----------------------------------------|-------------------------------------------------------------|
| `appweaver.json` → `config`             | Always (base configuration)                                 |
| `appweaver.json` → `environments.<env>` | `NODE_ENV` resolves to `<env>` (`development` → `dev`, ...) |
| `appweaver.<env>.json` → `config`       | The file exists (optional, i.e. mounted in a container)     |
| `.env`, `.env.<env>`, process env       | Always, overriding the config files                         |

The samples and the scaffolded projects keep every environment in `appweaver.json`. For example, its `config` sets the
server port, database URL, and app metadata, the `dev` section enables debug logging with pretty-printing, while the
`test` section redirects the database to a temporary path, selects the `memory` providers of the memory and the queue
and the `json` mailer, and disables the scheduler auto-start. Only `appweaver.json` may declare `environments`.
Each file can also be YAML (`appweaver.yml`), as `create-appweaver --yaml` scaffolds it: `reports-worker` uses it, the
other samples JSON.

### Seeding the database

Seeders live in `database/seeders/` and are executed in filename order:

```bash
weaver seed               # or: npm run seed
npm run verify            # every migration and seeder on an empty scratch database (weaver migration verify)
```

`npm run verify` needs no setup in the SQLite samples; the others take the URL of an empty database,
`npm run verify -- --database-url <url>`. Run it after changing a model, a migration or a seeder of a sample.

### Testing

```bash
# Unit tests
npm run test

# End-to-end tests
npm run e2e
```

E2E tests use `weaver test setup` / `weaver test reset` / `weaver test teardown` to manage a temporary test database and
storage directory. Setup and teardown are wired for the whole run, but each test file must register the reset itself
with `afterAll(resetTestData, 10_000)`, declared after the hook that stops the application. The e2e Jest config runs
the files one at a time (`"maxWorkers": 1`, which the `data` module of `@appweaver/create` sets): on a database server,
the `prisma migrate reset` of one file drops the schema, `_prisma_migrations` included, under a file resetting or still
running beside it (`P1014`), and on SQLite it wipes the data of a running file. Keep it in every e2e config with a
database reset.

### Docker

The included `Dockerfile` and `start.sh` support multiple entry points:

```bash
start.sh app          # Start the application server
start.sh migrations   # Apply database migrations
start.sh seed         # Seed the database
```

### Kubernetes

Every sample with a `Dockerfile` has the Helm chart of the `kubernetes` module in `chart/`, written by `weaver module
add kubernetes`. Its `values.yaml` differs from a scaffolded one in what runs the sample on the Kubernetes of Docker
Desktop the way `docker-compose.yml` does: the `dev` environment, the sample-only secrets of `.env.example`, and
`host.docker.internal` as the host of the database, Redis and S3 services of the compose file, which publish their
ports on the host. The image is the one the compose file builds. The cluster of Docker Desktop reads it from the
local image store only with the containerd image store or the kubeadm cluster: the node of its kind cluster has a
store of its own, which the image is loaded into (`ImagePullBackOff` otherwise):

```bash
docker compose up -d postgres redis        # the services of the sample, none for the SQLite ones
docker build -t webshop-api:latest .
docker save webshop-api:latest | docker exec -i desktop-control-plane ctr -n k8s.io images import -   # kind only
helm upgrade --install webshop-api ./chart
kubectl port-forward service/webshop-api 5002:80
helm uninstall webshop-api                 # the volumes stay, as the data of a deployment would
kubectl delete pvc -l app.kubernetes.io/instance=webshop-api
```

The samples keep their files (and the SQLite ones their database) on volumes, so each runs one instance whose init
container applies the migrations and the seeders, and the worker instances are generated turned off. A change of the
chart templates in `packages/create/templates/modules/*kubernetes/` is copied into the samples with `weaver module
add kubernetes --force`, which replaces their `values.yaml` too: restore the values of the sample from the diff.
`helpdesk-api` is not detected as a `data` project (it has no `@appweaver/sharp`), so its `migrations-job.yaml` and
the database values are copied by hand.

## Other samples

Scaffolded with `@appweaver/create`, each showcases a different part of the framework and documents it in its own
`README.md`. They follow the `cms-api` workflow above, with the differences listed here.

| Sample                         | Runtime | Database             | Showcases                                                                                                                                                                                                                                                                                                 |
|--------------------------------|---------|----------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `samples/webshop-api`          | Node    | PostgreSQL + Redis   | Transactional checkout, orders paid on the hosted page of a payment gateway (`@appweaver/payments`, Stripe or the fake gateway) and moved by its payment events, API key partner, localized order emails, product price and stock time series in a TimescaleDB hypertable, OpenTelemetry traces across the request reporting a payment and the job delivering its event (Jaeger), an AI support assistant with tools on Ollama or OpenAI, orders paid in USDC from a linked wallet by a contract event listener (`@appweaver/blockchain`) |
| `samples/hr-api`               | Node    | SQL Server           | Multitenancy (`tenancy.enabled`): a company per tenant, per-company unique constraints, Prisma queries scoped with `tenantWhere`, a task opening a company; `Employee` auth model with UUIDv7 ids, permission based access, team policies, soft delete cascades                                           |
| `samples/helpdesk-api`         | Node    | MySQL (MariaDB)      | Non-auth customers connected by email, auto-assignment, SLA escalation job, SMS 2FA of the admin, ticket notifications by email and SMS and the replies of the customers by SMS on the channels of `@appweaver/messaging`, team workload time series with a retention                                                                                                                                                              |
| `samples/movies-api-bun`       | Bun     | SQLite (libsql)      | Public cached catalog, join model with payload, OAuth2 sign-up, sign-in with a wallet (`@appweaver/blockchain`), generated typed client, live chat and watchlist sync over WebSocket and SSE, a curator commentary streamed in and out to every viewer                                                                                                     |
| `samples/inbox-processor`      | Node    | SQLite + Redis       | A file, API and mailbox fed BullMQ pipeline with retries, a local module with a watcher service and routes, the emails of an IMAP mailbox handed to a listener of `@appweaver/messaging`                                                                                                                                                                                                         |
| `samples/reports-worker`       | Node    | SQLite               | No server: daily reports by cron stored in an S3 bucket (`@appweaver/s3`), archive job, CSV import and report tasks, the health listener                                                                                                                                                                                                       |
| `samples/loan-calculator`      | Node    | —                    | Core only (no data, no web): a local module, its config, a cached calculator service, `weaver run` tasks                                                                                                                                                                                                  |
| `samples/vehicle-tracking-api` | Node    | PostgreSQL (PostGIS) | Spatial fields of every type on the `postgis` provider (`_near`, `_within`, `_withinBox`, `_intersects`), telemetry of an API key gateway building trips and raising geofence, speed and route alerts, vehicle readings in a TimescaleDB hypertable, a trip simulator task                                |

- `reports-worker` (`--add scheduler s3 docker --exclude web --yaml`) and `loan-calculator` (`--exclude data web`) show the
  applications without a server: the worker is kept running by its cron jobs and answers the health checks on
  `healthCheck.port`, the calculator starts, calculates and stops, and both do their work in `weaver run` tasks.
  `loan-calculator` has no database, so no migrations, seeders or e2e database setup.
- `reports-worker` stores its report files with `@appweaver/s3`, in the bucket of the `s3` service of its compose file
  (`docker compose up -d s3`): SeaweedFS in its one-process `mini` mode. It creates the bucket of the sample on its
  first start (`-bucket`), and is healthy once the bucket exists. Its `test` environment sets
  `storage.provider: local`, so the unit and end-to-end tests need no S3 server.
- The PostgreSQL, MySQL and SQL Server samples start their database with `docker compose up -d postgres redis` (or
  `mysql`, `sqlserver`); their end-to-end tests run against a `-test` database of the same container. The SQL Server
  sample connects as `sa` (`${DB_USER:-sa}`), whose password SQL Server requires to be complex. The PostgreSQL
  service of `webshop-api` runs the TimescaleDB image, the one of `vehicle-tracking-api` the `timescaledb-ha` image
  holding PostGIS too, published on the host port 5433 (`${DB_PORT:-5433}` in its URL, `5432` in the compose
  services) so it runs beside a local PostgreSQL.
- `webshop-api` and `movies-api-bun` use `@appweaver/blockchain` on its built-in `mock` network in dev and in their
  tests, so neither needs a node: the webshop plays the chain in
  [`usdc-mock-wallet.ts`](../../samples/webshop-api/src/features/payments/usdc-mock-wallet.ts) and its e2e test
  (`mockChain`, the `blockchainEventsPoll` maintenance job run by hand), the movies e2e signs with `mockSignature`.
  `movies-api-bun` also configures `mainnet`, where the signature of a real wallet is verified without a request to
  a node (`blockchain.auth.contractWallets: false`).
- `inbox-processor` and `helpdesk-api` use `@appweaver/messaging` without an account of a provider in dev and in
  their tests: the `mail` channel of the inbox processor is an IMAP mailbox in its config and a `memory` one in the
  `dev` and `test` environments, fed by its `POST /api/inbox/mail/simulate` route, until the `MESSAGING_CHANNELS_MAIL_*`
  variables of `.env` name a real mailbox. The helpdesk sends on the built-in `email` channel and on its `sms`
  channel, the Twilio number, which also receives the replies of the customers (`features/intake/sms-replies.ts`):
  a `memory` channel in the `dev` and `test` environments (`memoryMailbox('sms').sent()` and `.deliver()`, or a
  request to its webhook), until `MESSAGING_CHANNELS_SMS_DRIVER=twilio` of `.env`. It stores what it sends as
  `OutboundMessage` records (`messaging.sentHistory.enabled` and the `storeSent` of both channels); the inbox
  processor only receives and stores none.
- Like a generated project, every sample configures its database and Redis URLs in `appweaver.json`, referencing the
  database password of `.env` (copied from `.env.example`) as `${DB_PASSWORD}`, and the hosts as
  `${DB_HOST:-localhost}` and `${REDIS_HOST:-localhost}`, and the ports as `${DB_PORT:-<port>}` and
  `${REDIS_PORT:-6379}`, the host ports the compose services publish, which the compose application services override.
  The database name and user are `${DB_NAME:-<sample name>}` and `${DB_USER:-<sample name>}`, also in the compose
  database service.
  The MySQL sample mounts `database/mariadb-init.sh`, granting its user the shadow and the test databases.
  `vehicle-tracking-api` runs its migrations as the owner (`database.migrationUrl`, `${DB_MIGRATION_USER}` and
  `${DB_MIGRATION_PASSWORD}`) and the application as `${DB_USER}` (`database.url`), a user of the rows only, created by
  its `database/postgres-init.sh`.
- The seeders, tests and examples of the samples use English names.
- The driver adapters of all the samples are root dev dependencies, so the samples run on the root `node_modules`.
- Like a generated project, every sample takes its lint, format and test tooling from its `@appweaver/tooling` dev
  dependency: the `eslintConfig` of its `eslint.config.mjs`, the `prettier` key of its `package.json` and the
  `@appweaver/tooling` preset of its Jest configs, run by its `lint`, `format` and `test` scripts (`weaver lint`,
  `weaver format`, `weaver test`). In the monorepo they resolve the `node_modules/@appweaver/tooling` of the last
  build, so `npm run format`, `npm run format:check` and `npm run lint` need `npm run build` first. A sample keeps
  only the options of its own beside the preset (the database setup of its e2e config, a test timeout).
- Each sample also declares every package it needs (`@appweaver/data`, `@appweaver/web` and the driver packages it
  uses, `@appweaver/sharp` for the image transforms, `@appweaver/ffmpeg` in `cms-api` for the audio and the videos),
  locked in its own `package-lock.json` (`bun.lock` for the Bun sample) to the published `@appweaver/*` release, so
  its Docker image builds with a clean install outside the monorepo. The lockfiles are regenerated after every
  release, or on demand with `npm run samples:lock`.
- `npm run samples:manage -- <operation> [params...] [samples...]` (`tools/manage-samples.js`) runs an operation in
  every sample it applies to, or in the named ones: `regenerate-db` replaces the migrations of each sample with a
  database with a single `init` migration and recreates its database (the Prisma schema is written again from the
  empty database first, so the `init` migration leaves the generated columns to the SQL migrations, which
  `weaver migrate` applies after a `weaver build`, a last `weaver migration new` recording them in a
  `generated_columns` migration), and `run <script>` runs a `package.json` script of
  every sample having it, with Bun in the Bun sample (`run generate`, `run seed`), and `exec <command>` runs a shell
  command in every sample (`exec "docker compose up -d"`). The words after `--` are the last parameter, so they may hold
  options of their own and the samples come before it (`exec hr-api --parallel -- docker compose down -v`). The
  database operations need the
  PostgreSQL, MySQL and SQL Server containers running, and `run generate` runs the built `node_modules/@appweaver`, so
  run `npm run build` first or it generates the models of the last build. The samples run one after another, stopping at
  the first failure, or with `-p, --parallel` (anywhere before `--`) all at once, every output line prefixed with its
  sample and every failure reported at the end. A new operation is an entry of its `operations`, with the names of its
  `params`, and `options: true` when the words after `--` are optional options of its command.
- The load tests are operations of `samples:manage` too, never root scripts: `load` seeds the main model
  of a sample to a size and load-tests it with autocannon, `probe` measures its idle timer wake-ups and memory, and
  `load-summary` prints the reports of `reports/load` as tables (`npm run samples:manage -- load cms-api -- --setup
--size 100k`). Each sample holds its load definition in `test/load/load.js`, the scripts are in `tools/load`
  ([load-tests.md](./load-tests.md)). Never run them with `--parallel`.
- The Node samples build before their end-to-end tests (`pree2e`), since the application loads the compiled `dist/src`.
- The Bun sample runs its scripts with `bun run`. Bun runs every test file in one process, where the application
  context is frozen once an application starts, so its end-to-end files share one application instead of resetting the
  database in between. `tools/copy-packages.js` writes an empty `tsconfig.json` into every package copied to
  `node_modules/@appweaver`, otherwise Bun would resolve their imports through the root `paths` to the package sources
  and load every package twice.

---
