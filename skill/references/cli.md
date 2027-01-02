# CLI

All long flags are kebab-case, and an option taking a value requires it (`--types-path <path>`). A flag that turns a
default behavior off is a `--no-*` negation (`--no-registry`, `--no-skill`), so leaving it out keeps the behavior on.
The short flags have one meaning in every command: `-h` help, `-v` version, `-o` the output of a command, `-p` the
TypeScript project, `-w` watch, `-y` yes and `-f` force; every other flag has none. A path flag ends with `-path` for a
file and `-dir` for a directory (`--prisma-schema-path`, `--client-dir`).

Every command printing a report takes `--json` (`config print`, `config check`, `doctor`, `module list`, `routes`,
`run` without a task), printing the same data as one JSON document on one line of stdout, with the same exit code.
Anything else, the logs and the errors, goes to stderr, so `weaver doctor --json | jq` reads the report alone.

The CLI needs only `@appweaver/core`. `generate`, `seed` and `test setup` load the `@appweaver/data` package of the
project when they run, and exit with `weaver <command> needs the @appweaver/data package` without it.

## `weaver` — Top-level

```
weaver <command> [options]
```

| Option/Command   | Alias | Description                                      |
| ---------------- | ----- | ------------------------------------------------ |
| `build`          | `b`   | Build the application                            |
| `config`         | `cfg` | Inspect the configuration                        |
| `doctor`         |       | Check the project and print what to fix          |
| `openapi`        | `oa`  | Generate the OpenAPI specification               |
| `resource new`   |       | Create the files of a new resource               |
| `routes`         |       | Print the routes, events and tools of the models |
| `generate`       | `g`   | Generate the types and the schemas               |
| `migrate`        | -     | Apply the pending database migrations            |
| `migration`      | -     | Create, check and verify the migrations          |
| `module`         | `mod` | Manage the modules of the project                |
| `run`            | `r`   | Run a one-shot task, or list the tasks           |
| `seed`           | `sd`  | Seed the database                                |
| `start`          | `s`   | Start the application                            |
| `test`           | `t`   | Set up, reset and tear down the test environment |
| `upgrade`        | `up`  | Upgrade the Appweaver packages                   |
| `help [command]` |       | Output usage information of a command            |
| `-v, --version`  |       | Output the current version                       |
| `-h, --help`     |       | Output usage information                         |

---

## `weaver build`

```
weaver build|b [options]
```

Build the application.

| Option                 | Description                    | Default               |
| ---------------------- | ------------------------------ | --------------------- |
| `-p, --project <path>` | TypeScript project config file | `tsconfig.build.json` |
| `-h, --help`           | Output usage information       |                       |

Compiles the project with `tsc` into the build directory, then replaces the path aliases of the compiled files (the
`paths` of the project config file, `@/users/model`) with the relative paths Node loads (`./users/model`). `weaver
start --watch` does the same after every compilation.

---

## `weaver config`

```
weaver config|cfg <command> [options]
```

Inspect the configuration of the application. Each subcommand creates the application without starting it, so the
config sections of the enabled modules (the installed packages and `src/modules/*`) and of the application files are
all defined.

| Command            | Description                                                          |
| ------------------ | -------------------------------------------------------------------- |
| `schema [options]` | Generate the JSON Schema of `appweaver.json`                         |
| `print`            | Print every config value with its source, the secrets hidden         |
| `check`            | Validate the config of every enabled module, exit with 1 on an error |

### `weaver config schema`

| Option                     | Description                    | Default                   |
| -------------------------- | ------------------------------ | ------------------------- |
| `-o, --output-path <path>` | Output path of the JSON Schema | `./appweaver.schema.json` |

Writes the JSON Schema of `appweaver.json`, built from the config sections of the enabled modules: every key under its
camelCase name in the nested object of its section, with its type and default, for `config` and each
`environments.<env>`. The `$schema` of `appweaver.json` points to it (`"$schema": "./appweaver.schema.json"`, or the
`# yaml-language-server: $schema=./appweaver.schema.json` comment of an `appweaver.yml`), for the
completion and validation of the module packages' sections too. `weaver generate` writes the same file from the
sections the modules list, while this command creates the application, so it also finds a section defined in an
application file outside a module.

### `weaver config print`

Prints the environment, then every flattened key sorted by name, with its source and value:

```
Environment: dev

SECURITY_JWT_SECRET  env       "********"
SERVER_PORT          json      5000
STORAGE_PROVIDER     default   "auto"
```

The source is `override` (`configOverrides` of a test), `env` (the environment and the `.env` files), `json` (the
`appweaver` config files, the YAML ones too), `module` (the `configDefaults` of an enabled module) or `default` (the schema default), the
one `configSource(key)` of `@appweaver/common` returns.
A value is hidden when its key ends with `PASSWORD`, `SECRET`, `TOKEN`, `PRIVATE_KEY`, `CREDENTIALS` or `API_KEY`, or
its schema has the `secret: true` option, and so is the property of a record entry (an AI endpoint's `apiKey`). In the
other values (and the strings of an array), the password of a URL (`postgresql://app:********@db/shop`), a URL parameter
with such a name (`password=`, `?api_key=`) and a `Name: value` header carrying credentials (`Authorization`, `Cookie`,
`x-api-key`) are hidden. The errors of the invalid sections are printed after the table, with exit code 1. `--json`
prints `{ environment, keys: [{ key, value, source }], errors }`.

### `weaver config check`

Parses every section and exits with 1, listing the errors, when a value is missing or invalid. An error names only the
invalid keys, each with its environment variable and JSON path. Run it in CI with the deployed environment, so a bad
value fails the pipeline instead of the startup:

```sh
NODE_ENV=prod weaver config check
```

`--json` prints `{ environment, valid, errors }`.

## `weaver doctor`

```
weaver doctor [--no-database] [--json]
```

Checks the project and prints each check as `ok`, `warn` or `FAIL`, with the command fixing it. It exits with 1 when a
check fails, so an agent or a CI step runs it first:

| Check            | Fails or warns when                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| `runtime`        | Node is older than 24.7 (Bun passes)                                                                  |
| `packages`       | a package is not installed (fail), the versions differ, or the replaced `@sinclair/typebox` is left   |
| `env`            | the project has a `.env.example` but no `.env`                                                        |
| `config`         | the application fails to load, or a config section is invalid (fail)                                  |
| `generated`      | with `@appweaver/data`: the types or the Prisma schema are missing (fail) or older than a model file  |
| `migrations`     | with `@appweaver/data`: migrations are pending, or the status fails; `--no-database` skips it         |
| `sql-migrations` | with `@appweaver/data`: SQL migrations are pending (warn), or one changed after it was applied (fail) |
| `skill`          | a file of the skill (`SKILL.md`, `GUIDELINES.md`, `references/`) differs from `@appweaver/skill`      |

`--no-database` skips both migration checks, which connect to the database. `--json` prints the checks as
`[{ name, status, message, hint }]`. On a database another application manages (`database.managed: false` or
`database.schemaSource: 'database'`) the migration checks are replaced by a passing note.

---

## `weaver openapi`

```
weaver openapi|oa [options]
```

Generate the OpenAPI specification of the application.

| Option                     | Description                                            | Default          |
| -------------------------- | ------------------------------------------------------ | ---------------- |
| `-o, --output-path <path>` | Output path of the OpenAPI specification               | `./openapi.json` |
| `--format <format>`        | Format of the OpenAPI specification (`json` or `yaml`) | `json`           |

When `--format yaml` is used and `--output-path` is left at its default, the output path becomes `./openapi.yaml`.
Missing output directories are created automatically. The command fails with a message when the `@appweaver/web`
module is not installed or disabled (`APP_MODULES_DISABLED`).

---

## `weaver routes`

```
weaver routes [options]
```

Print every route, realtime event and MCP tool of every model, a section per model and per view of it
(`Post (view public)`), then the other routes of the application and its modules. Creates the application without
starting it, like `weaver openapi`, and reads the routes the server registered, so every column is what the server
enforces:

- **Access**: `public`, `authenticated`, or the roles, permissions and auth types the route needs, resolved from its
  own config, the routes it inherits from and the `defaults`. An event or a tool has the access of its action object,
  else of the `events` or `mcp` config, else of the route of its action (`find` for an event). A route of the
  application declaring none of these options shows the security of its OpenAPI schema, or `-` when it has none (its
  own hooks decide).
- **Cache**: the time-to-live and the scope of a cached route (`cache 60000 ms public`), the `cache.defaultTtl` when
  it sets none, and nothing with `cache.enabled` off.

| Option           | Description                                                   | Default |
| ---------------- | ------------------------------------------------------------- | ------- |
| `--model <name>` | Print the ones of a model alone, its views included           | -       |
| `--json`         | Print the output as JSON on stdout, for scripts and AI agents | false   |

```
Post
  GET    /api/posts/:id        find    public            cache 60000 ms public
  POST   /api/posts/query      query   public            cache 60000 ms public
  POST   /api/posts            create  roles Admin,User
  event  resource:Post.update  update  roles Admin
  tool   post_query            query   public

Post (view public)
  GET  /api/public/posts/:id  find  public  cache 60000 ms public
```

With `--json`, a group is `{ model, view, lines }` and a line `{ kind, method, name, action, access, cache }`, `cache`
being `{ ttl, scope }`.

---

## `weaver generate`

```
weaver generate|g [options]
```

Generate the TypeScript types and the Prisma schema of the models, and the JSON Schema of `appweaver.json`. The flags
select the outputs; with none, it generates all three, the types and the Prisma schema only when `@appweaver/data` is
enabled.

| Option                        | Description                                        | Default                                         |
| ----------------------------- | -------------------------------------------------- | ----------------------------------------------- |
| `--types`                     | Generate the TypeScript types                      | —                                               |
| `--prisma-schema`             | Generate the Prisma schema and client              | —                                               |
| `--config-schema`             | Generate the JSON Schema of `appweaver.json`       | —                                               |
| `--no-config-schema`          | Leave the config schema out of a run without flags | written                                         |
| `--model-pattern <pattern>`   | Glob pattern of the model files                    | from config (`RESOURCE_MODEL_PATTERN`)          |
| `--types-path <path>`         | Output path of the TypeScript types                | from config (`RESOURCE_GENERATED_TYPES_PATH`)   |
| `--prisma-schema-path <path>` | Output path of the Prisma schema                   | from config (`DATABASE_SCHEMA_PATH`)            |
| `--client-dir <dir>`          | Output directory of the Prisma client              | from config (`DATABASE_CLIENT_OUTPUT_DIR_PATH`) |
| `--config-schema-path <path>` | Output path of the JSON Schema of `appweaver.json` | `./appweaver.schema.json`                       |
| `--no-registry`               | Skip registering the model types                   | registered                                      |
| `--no-prune`                  | Keep the framework models not used                 | pruned                                          |
| `--verbose`                   | Print verbose output                               | `false`                                         |

Per model, the type file holds `<Model>`, `<Model>Single`, `<Model>Multiple`, `<Model>Create`, `<Model>Update`,
`<Model>RelationCreate`, `<Model>RelationUpdate`, `<Model>RelationInput`, `<Model>Query`, `<Model>Sort`,
`<Model>Aggregate`, `<Model>Series` (the values of its `series` fields, if any), and last `<Model>ResourceService`, the
`injectService` type of that model. The file ends by
registering the types of every model in the `ResourceRegistry` of `@appweaver/common`, which lets the factories and
`injectService` infer them from a model name. `--no-registry` leaves the registration out. Without any model the file
holds only `export {};`, so the `export * from './generated'` of the types index still compiles.

A model with `series` fields gets the `<Model>Series` table of its points in the Prisma schema (see
[timeseries](./timeseries.md)), left out when another store holds them: `timeseries.provider` set to `memory`, `none` or a
module path, or `auto` with a module package of another store enabled. `weaver test setup` follows the
provider of the `test` environment.

A spatial field gets its GeoJSON and bounding box columns, and with the `postgis` provider of `spatial.provider` (the
default on PostgreSQL) its PostGIS geometry column, a GiST index and the `postgis` extension of the datasource, with
`timescaledb` beside it for series on the `timescale` provider (see [spatial](./spatial.md)). The types use the geometry types of `@appweaver/common`, i.e. `GeoPoint`.

The models come from the project and from the `resources` of the enabled modules (see [modules](./modules.md)). The
framework models reach the schema only when the project uses them: `Role`, `Permission`, `ApiKey`, `OneTimeToken`,
`AuthSession` and `ConnectedAccount` with an auth model, `File` when a model declares `files`, and `Seeder` when the seeders directory
exists (or an enabled module declares `seeders`). `--no-prune` keeps all of them.

A model file that fails to load (a syntax error, an error thrown on import, a model defined twice) fails the command
with exit code 1, naming the file, and a relation to a model that is not defined fails it with exit code 2, both
before the types or the schema are written: a model left out would be dropped from the schema, and its table by the
next migration. `weaver migration new` (even with `--create-only`) and `weaver migration check` (exit code 2) refuse
to run on such a model file too.

The registry belongs to the application: in a module package (`appweaver.module` in its `package.json`) `weaver
generate` never writes it, and in an application it leaves out, with a warning, the models of a module package whose
declaration files register them already, so no model is registered twice.

On a database another application manages ([database.md](./database.md#a-database-another-application-manages)):

- `database.managed: false` writes the schema and the client, but no SQL migration of the generated columns and
  expression indexes, which belong to the managing application.
- `database.schemaSource: 'database'` reads the Prisma schema from the database (`prisma db pull`, into the schema
  file already there, or a new one) instead of building it from the models, then generates the client. The types are
  still generated from the models, if any.
- `database.clientModule` writes the schema and validates it (`prisma validate`), generating no client: the one of
  the module is used.

The config schema is `appweaver.schema.json`, the JSON Schema the `$schema` of `appweaver.json` points to, built from
the config sections the enabled modules list in their manifests, so rerun it after adding a module. `weaver generate
--config-schema` writes it without loading `@appweaver/data`, so it works in an application without a database too.

---

## `weaver migrate`

```
weaver migrate [options]
```

Apply all pending database migrations (`prisma migrate deploy`). It creates no migration and never prompts, which
makes it the command to run in CI, in containers, and in production. It connects with `database.migrationUrl`, or
`database.url` when not set (the `url` of `prisma.config.ts` is `migrationUrl()` of `@appweaver/data/config`).

On PostgreSQL, it then sets up what the migrations do not hold, with the same URL: the hypertables and policies of the
`timescale` time series provider and the geometry triggers of the `postgis` spatial provider. The application sets them
up when it starts too, but only a user owning the tables can, so this lets the application connect as a user that only
reads and writes the data. The setup loads the models of the build (`./dist/src`), so build before migrating.

| Option            | Description                                                             | Default |
| ----------------- | ----------------------------------------------------------------------- | ------- |
| `--no-setup`      | Skip the setup of the hypertables and the geometry triggers             | set up  |
| `--fix-checksums` | Record the new checksum of a SQL migration changed after it was applied | `false` |
| `--dry-run`       | Print the pending migrations and their SQL without applying them        | `false` |

It is refused with exit code 1 on a database another application manages (`database.managed: false` or
`database.schemaSource: 'database'`), like `weaver migration new|verify|reset` and `weaver seed`: run it in the
application managing the database.

After the Prisma migrations it applies the SQL migrations of `database.sqlDirPath` and of the modules
([database.md](./database.md#sql-migrations)), then sets up the database.

`--dry-run` reads the pending migrations from `prisma migrate status` (Prisma has no dry run of `migrate deploy`) and
prints the `migration.sql` of each one, without changing the database. It exits with an error when `weaver migrate`
would apply none: on a failed migration to resolve first, diverged histories or an unreachable database. A database
without a migration history is named, since Prisma migrates it only when it has no tables. Review what a deployment
applies before running it:

```sh
NODE_ENV=prod weaver migrate --dry-run
```

---

## `weaver migration`

```
weaver migration [options] [command]
```

Create, check and verify the database migrations, and reset the database. They are development commands, run against
the local database, or a scratch one for `verify`.

**Subcommands:**

| Command            | Description                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `new <name>`       | Create a new database migration and apply it                                                                                  |
| `check [options]`  | Check whether the models need a new migration, print its SQL, or whether a database another application manages still matches |
| `verify [options]` | Verify a fresh deployment: every migration and seeder on an empty database                                                    |
| `reset [options]`  | Reset the database                                                                                                            |

### `weaver migration new`

Runs `prisma migrate dev --name <name>`: creates the migration of the model changes and applies it to the local
database. With `--create-only`, the migration is created without being applied, so its `migration.sql` can be edited
first (custom SQL Prisma does not generate: a trigger, a view, an expression or partial index, an extension), then
applied by `weaver migration new` again or `weaver migrate`. Prisma drops by the next migration what it can model but
the Prisma schema does not declare (a column, a plain index), so only add objects Prisma cannot model this way, and
prefer the SQL migrations for custom SQL: `weaver migration new <name> --sql [--database <type>]` creates
`database/sql/<timestamp>_<name>[.<database>].sql` instead ([database.md](./database.md#sql-migrations)). The command
fails before creating a Prisma migration that would drop a column or an index a SQL migration created.

With generated columns in the models ([resources.md](./resources.md#generated-columns)), it first creates and applies
the Prisma migration `<timestamp>_generated_columns` recording them, when they are new or changed: a SQL migration
creates them, which `prisma migrate dev` would otherwise report as a drift of the database. Commit it with the
migration created after it. When it cannot be applied (a database without the tables of the models), the command
removes it and marks it as rolled back, so the next run is not refused with `P3009`.

### `weaver migration check`

Tells whether the models changed without a migration, like `makemigrations --check` of Django. It builds the Prisma
schema from the model files without writing it, compares it with the local database (`prisma migrate diff`, read-only)
and prints the SQL `weaver migration new` would create.

| Option                      | Description                                        | Default     |
| --------------------------- | -------------------------------------------------- | ----------- |
| `--model-pattern <pattern>` | Glob pattern of the model files                    | from config |
| `--no-prune`                | Keep the framework models the project does not use | pruned      |

| Exit code | Meaning                                                                                  |
| --------- | ---------------------------------------------------------------------------------------- |
| `0`       | No migration is needed                                                                   |
| `1`       | A migration is needed, its SQL is printed                                                |
| `2`       | The check cannot run: pending migrations (run `weaver migrate`), an unreachable database |

```sh
weaver migration check
# A migration is needed, it would run:
#
# -- AlterTable
# ALTER TABLE "Category" ADD COLUMN "color" TEXT;
#
# Create it with: weaver generate && weaver migration new <name>
```

- The database must have every migration applied, since it stands for the migrations: a change made to it by hand
  shows up as a difference.
- The schema comes from the models, so the check also catches a model changed without `weaver generate`, and then
  names `weaver generate` in the command to run.
- In CI, run it after `weaver migrate` on the database of the job, to fail a change that lacks its migration.

On a database another application manages, the command creates no migration: it compares the database with the
application instead, read-only, with the same options and exit codes (`0` matches, `1` differs, `2` cannot run):

```sh
weaver migration check   # database.managed: false
# The database matches the models of the application.
# It also holds tables the application has no model of: public.invoices, public.payments.

weaver migration check   # database.schemaSource: 'database'
# The database changed since its Prisma schema was read, the schema differs from it by:
# ...
# Read the schema again with: weaver generate
```

- With `database.managed: false` the tables of the models must match the database, while the tables and enums the
  application has no model of are left out. The pending migrations are not checked, the migrations directory being
  the one of the managing application.
- With `database.schemaSource: 'database'` the schema file is compared with the database it was read from.

### `weaver migration verify`

Verifies that the project still deploys from scratch: it applies to an empty scratch database what a first deployment
runs, in its order, and fails when a step does. The seeders always run after every migration, with the Prisma client
and the code of today, so a seeder written for an earlier schema breaks on a new deployment only, where neither the
build (a new unique constraint, a row a later migration inserts) nor the tests (`weaver test setup` builds one
migration from the models and runs no seeder) catch it.

1. every Prisma migration of `database.migrationsDirPath` (`prisma migrate deploy`),
2. the SQL migrations and the database setup, like `weaver migrate`,
3. every seeder, like `weaver seed`.

| Option                 | Description                                          | Default                    |
| ---------------------- | ---------------------------------------------------- | -------------------------- |
| `--build-project`      | Build the project before verifying                   | `false`                    |
| `-p, --project <path>` | TypeScript project config file of `--build-project`  | `tsconfig.build.json`      |
| `--database-url <url>` | URL of an empty scratch database                     | a temporary file on SQLite |
| `--no-seed`            | Verify the migrations alone, without the seeders     | seeders run                |
| `--reset`              | Reset the scratch database of `--database-url` first | `false`                    |

```sh
npm run verify                                                           # the script of a new project, SQLite: a temporary file
npm run verify -- --database-url "$SCRATCH_DATABASE_URL"                 # an empty database of the job
weaver migration verify --database-url "$SCRATCH_DATABASE_URL" --reset   # run it again locally, without building
```

- The database of the project is never used: a `--database-url` of the database of `database.url` or
  `database.migrationUrl` is refused, whatever its user, password or options, like one of another database type. On
  SQLite the scratch database is a file of the temporary directory of the system, removed afterwards. A database
  server needs `--database-url`, a database Prisma creates when it does not exist yet, never dropped by the command.
- Only the database is a scratch one: a seeder writing a file, queueing a job or sending an email does it with the
  storage, the queue and the mail of the environment the command runs in, so run it in CI, or with seeders that only
  write to the database.
- The scratch database must have no migration applied, which fails the command before it changes anything. `--reset`
  drops its data first instead (`prisma migrate reset`), so only pass it with a database made for this.
- The seeders run from the build output with the providers of the project, like `weaver seed`: build first or pass
  `--build-project` (the `verify` script of a new project does), and give the job the services they connect to.
- It exits with `0` when every step ran, and with the code of the failing step otherwise. Run it in CI on every
  change of a model, a migration or a seeder.

### `weaver migration reset`

Drops the database, recreates it, and re-applies every migration (`prisma migrate reset`). **All data is lost.** Prisma
refuses the reset for an AI agent when `DATABASE_AI_DANGEROUS_ACTIONS_ENABLED` is `false`, like the `prisma migrate dev`
of `weaver migration new` and `weaver test setup`, see **Run tests** in [SKILL.md](../SKILL.md).

| Option        | Description                                               | Default |
| ------------- | --------------------------------------------------------- | ------- |
| `-y, --yes`   | Skip the confirmation prompt                              | `false` |
| `-f, --force` | Allow the reset outside the `dev` and `test` environments | `false` |

Without `--force` the command runs only when `NODE_ENV` resolves to `dev` or `test`, and aborts otherwise. Either
`--force` or `--yes` skips the Prisma confirmation prompt.

The SQL migrations of `database.sqlDirPath` are applied after the reset. A project without a Prisma migration yet has
no table for them, so they are skipped: run `weaver migrate` after the first `weaver migration new`.

---

## `weaver module`

```
weaver module|mod <command> [options]
```

Add and remove the optional modules of `@appweaver/create` in an existing project, from the templates of the
installed `@appweaver/cli`, install module packages, and create local modules. A module is enabled when the project
depends on its packages, `locales`, `docker`, `kubernetes` and `release` when `locales/`, `Dockerfile`,
`chart/Chart.yaml` and `.releaserc.yml` exist.

| Module      | Packages                | Requires | Files                                                                                                                              |
| ----------- | ----------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `redis`     | `@appweaver/redis`      | —        | The Redis service of `docker-compose.yml`                                                                                          |
| `queue`     | `@appweaver/bullmq`     | `redis`  | —                                                                                                                                  |
| `scheduler` | `@appweaver/cron`       | —        | —                                                                                                                                  |
| `mailer`    | `@appweaver/nodemailer` | —        | The email templates of `templates/` (`emails/`, `layouts/email`, `partials/email-button`), the `emails` texts of `locales/en.json` |
| `templates` | `@appweaver/handlebars` | —        | `templates/`, the Dockerfile `COPY` of the templates                                                                               |
| `locales`   | —                       | —        | `locales/en.json` (empty without the mailer), the Dockerfile `COPY` of the translation files                                       |
| `docker`    | —                       | —        | `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `start.sh`, `.gitattributes`, `database/mariadb-init.sh` (MySQL)              |
| `kubernetes` | —                      | `docker` | The Helm chart of `chart/`: its templates, and the sections of `values.yaml` of every enabled module                               |
| `release`   | —                       | `docker` | `.releaserc.yml`, and the pipeline of `--release-platform`: `.github/workflows/release.yml` or `.gitlab-ci.yml`                   |

### `weaver module list`

```
weaver module list|ls
```

List the modules, whether the project has them enabled, their packages, requirements and description. `--json`
prints them as `[{ name, enabled, packages, requires, description }]`.

### `weaver module new`

```
weaver module new <name> [--dry-run]
```

Create a local module in `src/modules/<name>/` (under `APP_SOURCE_PATH`), enabled by `APP_MODULES_PATTERN` without any
config:

| File        | Holds                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| `module.ts` | The manifest: its name, config, `loggers` and `main`, with commented `providers` and `services`      |
| `config.ts` | Its config section, named after the camelCase of the name (`audit-log` → `auditLog`), with `ENABLED` |
| `main.ts`   | The code run at startup: scheduled jobs, queue workers, event listeners                              |

The name must be kebab-case (`billing`, `audit-log`). The command fails, writing nothing, when a file of the module
exists. `--dry-run` prints the files without writing them.

### `weaver module add`

```
weaver module add <modules...> [options]
```

Add the modules, with the modules they require: their packages to `package.json` (at the versions of the release),
their values to `appweaver.json` (or `appweaver.yml`, keeping its comments), their files, and what they add to the other enabled modules. An existing file that
differs is skipped and reported. Adding `locales` restores the `t` calls of the scaffolded templates still holding
the English texts. The dependencies are installed when `package.json` changed. `--database` picks the database of
the `data` module (`weaver module add data --database postgresql`), SQLite by default; it is refused once `data` is
enabled, and reported as ignored when `data` is not added. `--release-platform` picks the pipeline of the `release`
module the same way (`weaver module add release --release-platform gitlab`), GitHub Actions by default, `none` for
`.releaserc.yml` alone (see [patterns](./patterns.md#releases)).

The command ends with its `Next steps`, what the added modules leave to do by hand. The modules changing the
database share one migration step, naming what each adds:

```
Next steps:
  - Run "npx weaver generate", then "npx weaver migration new add_data_web" to add to the database: the table of the seeders, the User model with its roles, permissions, API keys and tokens.
  - Run "npm run seed" once the database is migrated, to create the roles and the admin user.
```

| Module       | Next steps                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------- |
| `data`       | The migration of the table of the seeders                                                    |
| `web`        | The migration of the `User` model and the auth data model, then the seeders (`npm run seed`) |
| `mailer`     | The sender and the SMTP server of production, the emails logged in dev and test (`json`)     |
| `payments`   | The migration of the models of the payments, and the Stripe keys to set in `.env`            |
| `blockchain` | With `data`, the migration of the transactions and events, and the keys to set in `.env`     |
| `messaging`  | With `data`, the migration of the received messages, and the mailbox to set in `.env`        |
| `timeseries` | A migration once a model declares `series` fields, each getting its `<Model>Series` table    |
| `release`    | The job token permission of GitLab, or what a pipeline of your own provides (`none`)         |

A name that is not a scaffold module, with a scope, a `-` or a `/`, is a module package
(`weaver module add @acme/appweaver-gcs`), installed with
`npm install --ignore-scripts <package>` (`bun add` on Bun), so its install scripts never run. The command then
prints the providers of its manifest, selected in the provider key of their contract, and the modules it requires, or
that the package is not a module (no `appweaver.module` field in its `package.json`, or no valid manifest). With
`--dry-run` it prints the install command instead.

| Option              | Description                                      | Default   |
| ------------------- | ------------------------------------------------ | --------- |
| `--database <type>` | `sqlite`, `postgresql`, `mysql` or `sqlserver`   | `sqlite`  |
| `--release-platform <name>` | `github`, `gitlab` or `none`             | `github`  |
| `--no-install`      | Skip the installation of the dependencies        | installed |
| `--dry-run`         | Print the changes without applying them          | `false`   |
| `-f, --force`       | Overwrite the existing files instead of skipping | `false`   |
| `--verbose`         | Print verbose output                             | `false`   |

### `weaver module remove`

```
weaver module remove|rm <modules...> [options]
```

Remove the modules: their packages, their `appweaver.json` values (the ones changed in the project are kept), their
files (the whole `templates/`, `locales/` and `database/` directories, the Docker and release files), and what they added to the
other enabled modules. Removing `locales` writes the English texts of `locales/en.json` into the templates first.
Removing `mailer` deletes the `emails` texts of `locales/en.json` that still hold their scaffolded value. A module that
an enabled module requires is removed only along with it. In `src/` and `database/seeders/` only the unchanged files
of `web` are deleted (the `User` resource and its admin seeder), the changed ones are kept with a warning, and so is a
changed e2e test of `web`, a changed `.gitattributes` of `docker` and a changed `.gitlab-ci.yml` of `release`. Removing `data` deletes `database/` with its migrations and seeders, listing the ones written
in the project in a warning.

The command ends with its `Next steps` when a removed module changed the database (`web`, `payments`, `blockchain` and `messaging` with `data`): `weaver
generate`, then `weaver migration new remove_<modules>`, the migration dropping their tables with their data. Removing
`data` leaves no migrations, so it tells that the database keeps its tables, to drop by hand.

| Option         | Description                               | Default   |
| -------------- | ----------------------------------------- | --------- |
| `--no-install` | Skip the installation of the dependencies | installed |
| `--dry-run`    | Print the changes without applying them   | `false`   |
| `--verbose`    | Print verbose output                      | `false`   |

---

## `weaver resource new`

```
weaver resource new <name> [--no-service] [--no-routes] [--no-policy] [--dry-run]
```

Creates a resource in `<sourcePath>/resources/<name>/`, where the default patterns of `resource.modelPattern` and the
others find it. The name is kebab-case and singular (`blog-post` is the `BlogPost` model, its routes under
`/blog-posts`, the plural `createRoutes` derives: `person` is served under `/people`). It needs `@appweaver/data`:

| File         | Holds                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `model.ts`   | `createModel` with one `name` scalar to replace                                                                                 |
| `service.ts` | `createService` with a `beforeCreate` hook, left out with `--no-service` (which needs `--no-routes`)                            |
| `routes.ts`  | `createRoutes` with every route for the `Admin` role, left out with `--no-routes` or without `@appweaver/web`                   |
| `policy.ts`  | `createPolicy`: the admins read every record, a user the ones they created, an anonymous call none, left out with `--no-policy` |

It refuses to overwrite an existing file and prints the next commands, `weaver generate` and
`weaver migration new add_<name>`.

## `weaver run`

```
weaver run|r
weaver run|r <task> [args...]
```

Run a one-shot task with the application by its name or its file, or list the tasks without one (`weaver run --json`
lists them as `{ tasks: [{ name, description, module, file }], failed: [{ file, error }] }`; after a task, `--json` is
an option of the task, and before one it is refused). The server, the
health listener and the scheduled jobs never start (`SERVER_LISTEN`, `HEALTH_CHECK_PORT` and `SCHEDULER_AUTO_START_JOB`
are forced off), and the command exits with the number the task returns (`0` otherwise, `1` when it throws). Invalid
arguments and `--help` exit before the application starts. A task logs like the application (`log.level`,
`log.levels`), on stderr unless `LOG_STREAM` is set, so its stdout holds what the task prints alone
(`weaver run export > out.csv`), while the other commands keep the framework logs silent behind their own output.

A task is the default export of a file in `src/tasks/` (`APP_TASKS_DIR_PATH`), created with `createTask`. Only `run`
is required, and the values of the arguments and options are typed from their declarations:

```ts
// src/tasks/orders/count.ts, run with `weaver run orders:count Paid --min 2`
import { createTask, injectService } from '@appweaver/core';

export default createTask({
  description: 'Counts the orders of a status.', // listed by `weaver run`
  arguments: {
    status: { required: true, choices: ['Pending', 'Paid'] } // <status>: 'Pending' | 'Paid'
  },
  options: {
    min: { type: 'number', default: 1 }, // --min <min>: number
    quiet: { type: 'boolean', description: 'Print nothing.' } // --quiet: boolean
  },
  run: async ({ args, options }) => {
    const count = await injectService('Order').count({ status: args.status });
    if (!options.quiet) {
      console.log(`${count} orders`);
    }
    return count >= options.min ? 0 : 1; // the exit code
  }
});
```

| Field         | Description                                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `run`         | `({ args, options, argv }) => number \| void`, `argv` holding the arguments as given                                          |
| `name`        | Default: the path in the tasks directory (`orders/count.ts` is `orders:count`)                                                |
| `description` | Listed by `weaver run`, shown by `--help`                                                                                     |
| `arguments`   | Filled in the order of their keys: `description`, `type` (`string`, `number`), `required`, `variadic`, `default`, `choices`   |
| `options`     | A camelCase key is a kebab-case flag: `description`, `type` (`string`, `number`, `boolean`), `required`, `default`, `choices` |

The required arguments come before the optional ones and have no `default`, only the last one is `variadic`, and no
key is an integer, otherwise the task fails to run. A task declaring no `arguments` or `options` takes any, read from
`argv`.

```sh
weaver run                                 # list the tasks with their descriptions
weaver run orders:count --help             # the usage of a task
weaver run orders:count Pending --quiet    # run a task by its name
weaver run src/tasks/orders/count.ts Paid  # run the task of a file
```

The tasks of the enabled modules are listed and run too (see [modules](./modules.md)), a task of the application
replacing a module task of the same name: `maintenance` of core, and with `@appweaver/payments` the tasks
`payments-sync-plans [gateway]` (reads the recurring prices of the gateways into the plans) and
`payments-replay [id]` (processes the failed webhook events again, see [payments](./payments.md)), and with
`@appweaver/messaging` the tasks `messaging-sync [channel]` (reads the new messages of the channels now) and
`messaging-replay [id]` (hands the failed messages to their listeners again, see [messaging](./messaging.md)). A plain default function, `(args: string[]) => number | void`, still works,
receiving the raw arguments. On Node the tasks run from the build output (`dist/src/tasks/`), so build first.

---

## `weaver seed`

```
weaver seed|sd [options]
```

Seed the database.

| Option                 | Description                                                            | Default                                   |
| ---------------------- | ---------------------------------------------------------------------- | ----------------------------------------- |
| `--build-project`      | Build the project before seeding                                       | `false`                                   |
| `-p, --project <path>` | TypeScript project config file of `--build-project`                    | `tsconfig.build.json`                     |
| `--seeders-dir <dir>`  | Directory of the seeders                                               | from config (`DATABASE_SEEDERS_DIR_PATH`) |
| `--continue-on-error`  | Continue running the seeders when one throws an error                  | `false`                                   |
| `--fix-warnings`       | Fix the seeder warnings: a deleted file, a changed one when strict     | `false`                                   |
| `--dry-run`            | Print the pending seeders and the warnings to fix without running them | `false`                                   |

It is refused with exit code 1 on a database another application manages (`database.managed: false` or
`database.schemaSource: 'database'`), which that application seeds.

The seeders of the enabled modules (their `seeders` directory) run first, each recorded under its module name
(`billing/1-plans`), then the seeders of the application. A missing seeders directory is skipped with a warning, and
its recorded seeders are not reported as deleted; the command fails only when no directory is accessible.

A seeder runs once, recorded in the `_seeders` table with the checksum of its file:

- Changing a seeder that already ran is expected: the seeders always run after every migration, so they are kept in
  line with the models. A changed seeder is not run again, its new checksum is recorded with a line of output, and
  the change reaches the new deployments only. `DATABASE_SEEDERS_STRICT_CHECKSUMS=true` warns about it instead, on
  every run until `--fix-warnings` records the checksum.
- A change the existing databases need too (a new role, a new setting) goes into a new seeder, written so that it
  also runs after the changed ones on a new deployment (`upsert`, `connectOrCreate`), see
  [patterns.md](./patterns.md#writing-a-seeder).
- A seeder is recorded under its file name, so a renamed one runs again as a new seeder, and the old name warns as a
  seeder without a file: rename a seeder only before it ran anywhere, or one that is safe to run twice.
- A recorded seeder whose file is gone warns, and `--fix-warnings` removes its record.
- A run holds a lock of the database (an advisory lock on PostgreSQL, `GET_LOCK` on MySQL, `sp_getapplock` on SQL
  Server), so two `weaver seed` started together, i.e. by two instances of a deployment, run a seeder once: the
  second one waits, then finds it recorded. SQLite has no such lock: run one at a time.
- The checksum is the one of the file the command runs, the build output on Node: a compiler option changing the
  output (`target`, `removeComments`) changes it without a change of the source.

With `--dry-run`, the pending seeders are listed but not run, and nothing is recorded: the changed seeders and the
warnings are still reported, and the `--fix-warnings` fixes printed instead of applied. On a database that is not
migrated yet, every seeder is listed as pending.

`weaver migration verify` runs every migration and seeder on an empty scratch database, failing a seeder that no
longer works on a fresh deployment ([above](#weaver-migration-verify)).

---

## `weaver start`

```
weaver start|s [options]
```

Start the application.

| Option                 | Description                                                 | Default               |
| ---------------------- | ----------------------------------------------------------- | --------------------- |
| `-w, --watch`          | Run in watch mode (recompiles and restarts on file changes) | `false`               |
| `-p, --project <path>` | TypeScript project config file of the watch mode            | `tsconfig.build.json` |

The command exits with the exit code of the application, so a start that fails (an invalid config, a port in use, an
unreachable database with `database.requiredOnStart`) fails the command too, for a container restarted on failure or
a script. The watch mode keeps running and restarts the application instead; on the Node runtime it stops with the
exit code of the TypeScript compiler only when the compiler itself stops, i.e. for a `--project` file that does not exist.

A `SIGTERM` of the command is handed to the application, and the command ends with it, so a container whose main
process is `weaver start` shuts the application down gracefully (see
[dependency injection](./dependency-injection.md)). The generated `start.sh` runs it with `exec` for that reason.

In watch mode the server also restarts when a file of the template or translation directories (`TEMPLATE_PATH`,
`LOCALE_PATH`) changes, the Node runtime only while the last build succeeded.

---

## `weaver lint` and `weaver format`

```
weaver lint [--fix] [patterns...]
weaver format [--check] [patterns...]
```

Run the ESLint (default pattern `.`) and the Prettier (default pattern `./**/*.ts`, written unless `--check`) of the
project's `@appweaver/tooling` dev dependency. Without the package they exit with 1, naming the install command.

---

## `weaver test`

```
weaver test|t [options] [command]
```

Run the tests (`weaver test [patterns...]`), or set up, reset and tear down the test environment (the subcommands). The
tests run with the Jest of `@appweaver/tooling` on Node and `bun test` on Bun, with `NODE_ENV=test` unless the shell
sets `NODE_ENV` (the `NODE_ENV` of a `.env` file never applies to them).

| Option        | Description                                                | Default |
| ------------- | ---------------------------------------------------------- | ------- |
| `--e2e`       | Run the end-to-end tests (`test/e2e/jest.e2e-config.json`) | `false` |
| `--coverage`  | Collect the coverage                                       | `false` |
| `-w, --watch` | Run the tests again on every change                        | `false` |

**Subcommands:**

| Command              | Description                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------- |
| `setup [options]`    | Set up the temporary test data: the storage directory, the Prisma schema and the database |
| `reset [options]`    | Reset the test database and/or the storage files                                          |
| `teardown [options]` | Remove the temporary test directory                                                       |

### `weaver test setup`

Requires `NODE_ENV=test`.

| Option                        | Description                              | Default                                         |
| ----------------------------- | ---------------------------------------- | ----------------------------------------------- |
| `--temp-dir <dir>`            | Directory of the temporary test data     | `./temp`                                        |
| `--model-pattern <pattern>`   | Glob pattern of the model files          | from config (`RESOURCE_MODEL_PATTERN`)          |
| `--prisma-schema-path <path>` | Output path of the Prisma schema         | from config (`DATABASE_SCHEMA_PATH`)            |
| `--client-dir <dir>`          | Output directory of the Prisma client    | from config (`DATABASE_CLIENT_OUTPUT_DIR_PATH`) |
| `--migration-name <name>`     | Name of the initial migration            | `init_test`                                     |
| `-f, --force`                 | Reset a database not named as a test one | `false`                                         |
| `--verbose`                   | Print verbose output                     | `false`                                         |

Aborts unless the storage, schema and client paths all resolve inside `--temp-dir`, so a misconfigured test run cannot
touch the uploads, and unless the database is one of the tests: an SQLite file inside `--temp-dir`, or a database (or a
`schema` of its URL) with the word `test` or `e2e` in its name, i.e. `my-app-test`. So a `DATABASE_URL` of the shell or
of `.env`, which outranks the `test` environment of `appweaver.json`, never gets the development database wiped;
`--force` resets it anyway. The same holds for `weaver test reset`. The models are loaded before the temporary directory is removed: a model
file failing to load exits with code 1 and an undefined relation with code 2, like `weaver generate`, leaving the test
data of the last setup in place. It resets the test database (`prisma migrate reset --force`) before the
initial migration, since a PostgreSQL or MySQL test database keeps the tables and migrations of the last run.

`database.managed: false` does not change it: the test database is the application's own, created from its models.
With `database.schemaSource: 'database'` the tables do not come from the models, so `weaver test setup` only prepares
the storage directory and `weaver test reset` only clears it: create the tables of the test database yourself
([database.md](./database.md#the-database-of-another-system)).

### `weaver test reset`

Requires `NODE_ENV=test`. With no flags, resets both database and storage. The database is reset with
`prisma migrate reset`, which Prisma refuses to run for an AI agent when `DATABASE_AI_DANGEROUS_ACTIONS_ENABLED` is
`false`, see **Run tests** in [SKILL.md](../SKILL.md). An agent never changes it itself. The reset drops the whole
test database, so the e2e Jest config runs the test files one at a time (`"maxWorkers": 1`).

| Option             | Description                              | Default  |
| ------------------ | ---------------------------------------- | -------- |
| `--database`       | Reset the database                       | —        |
| `--storage`        | Reset the storage files                  | —        |
| `--temp-dir <dir>` | Directory of the temporary test data     | `./temp` |
| `-f, --force`      | Reset a database not named as a test one | `false`  |
| `--verbose`        | Print verbose output                     | `false`  |

### `weaver test teardown`

Requires `NODE_ENV=test`.

| Option             | Description                          | Default  |
| ------------------ | ------------------------------------ | -------- |
| `--temp-dir <dir>` | Directory of the temporary test data | `./temp` |
| `--verbose`        | Print verbose output                 | `false`  |

The test database of a server (PostgreSQL, MySQL, SQL Server) is kept, since `weaver test setup` resets it.

---

## `weaver skill`

```
weaver skill sync [--dry-run]
```

`sync` copies the skill files of the project's `@appweaver/skill` dev dependency into the `skills/appweaver/` of every
agent directory the project has (`.claude`, `.junie`, `.kiro`, `.pi`, `.github`, `.opencode`, `.agents`), replacing the
files of the previous version. The project's `AGENTS.md` or `CLAUDE.md` is never touched. It exits with 1 when the
package is not installed (`npm install --save-dev @appweaver/skill`).

| Option      | Description                                                            | Default |
| ----------- | ---------------------------------------------------------------------- | ------- |
| `--dry-run` | Print the skill directories that would be written without writing them | `false` |

---

## `weaver upgrade`

```
weaver upgrade|up [options] [packages...]
```

Upgrade the Appweaver packages. The companion packages installed in the project (Prisma and its adapters, TypeBox,
TypeScript) are bumped along to the exact versions the target release is built with, read from the
`scaffoldDependencies` of `@appweaver/cli` in the registry. The libraries of the drivers come with their `@appweaver/*`
packages. Missing packages are never added and newer ones never downgraded, except `typebox`, added to a project that
still has the `@sinclair/typebox` it replaces: change the imports, then uninstall the old package. Run `weaver generate`
afterward when Prisma is upgraded. The skill files are refreshed by `weaver skill sync` after the install.

An upgrade of every `@appweaver/*` package to a later major version needs no `--force`: npm installs them past the peer
dependencies of the installed versions, then a plain `npm install` checks the ones of the new versions, failing the
upgrade on a conflict.

**Arguments:**

| Argument   | Description                                                                    | Default                               |
| ---------- | ------------------------------------------------------------------------------ | ------------------------------------- |
| `packages` | The `@appweaver/*` packages to upgrade (i.e. `@appweaver/core @appweaver/cli`) | All installed `@appweaver/*` packages |

**Options:**

| Option                       | Description                                                                     | Default  |
| ---------------------------- | ------------------------------------------------------------------------------- | -------- |
| `--no-companions`            | Skip upgrading the companion packages                                           | upgraded |
| `--tooling`                  | Also upgrade the tooling packages outside `@appweaver/tooling` (`@types/bun`)   | `false`  |
| `--no-skill`                 | Skip upgrading the AI agent skill files in agent dirs (`.claude`, `.agents`, …) | upgraded |
| `--target-version <version>` | Version to upgrade the packages to                                              | `latest` |
| `--dry-run`                  | Print the packages that would be upgraded without installing them               | `false`  |
| `-f, --force`                | Upgrade despite the peerDependency version mismatches                           | `false`  |
| `--verbose`                  | Print verbose output                                                            | `false`  |
