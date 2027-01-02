# CLI reference: `weaver` and `weaver-client`

The commands of the CLIs, their options and what they run. Every CLI follows the conventions of `AGENTS.md`
(section 1). The user documentation of the commands is `skill/references/cli.md`, kept in step with this file.

## `weaver`

All commands are available via `weaver <command>`. In a project of the Bun runtime started with Node, `weaver.ts` runs
the command again in Bun (`runInBun` of `utils/process-util.ts`): the arguments passed as they are, without a shell,
with the environment of the shell (`shellEnv`, without the `.env` files the config loaded) and `--no-env-file`, since
the config of the Bun process loads them itself, and a `NODE_ENV` of `.env` would pass for the one of the shell. Every
command takes `-h, --help`, and the program takes `-v, --version`. The commands printing a report (`config print`,
`config check`, `doctor`, `module list`, `routes`, `run` without a task) take `--json` described by
`JSON_OPTION_DESCRIPTION` of `utils/output-util.ts`, building the report in `buildJsonReport` (whatever is printed
meanwhile, the `console.log` of an application or task file, goes to stderr) and printing it with `printJson` as one
JSON document on one line of stdout, with the same exit code; the errors go to stderr. A new report command takes it
too. Defaults marked "from config" come from `appweaver.json` or the matching environment variable.

---

### `weaver build` (alias: `b`)

Build the application in the current project.

```
weaver build [options]
```

| Option                 | Description                     | Default               |
|------------------------|---------------------------------|-----------------------|
| `-p, --project <path>` | TypeScript project config file. | `tsconfig.build.json` |

1. Removes the build directory (`APP_BUILD_PATH`, `./dist` by default).
2. Runs `tsc -p <project>`.
3. Replaces the path aliases in the emitted JS and declarations with relative paths (`resolvePathAliases` of
   `utils/path-alias-util.ts`): the `paths` and the `baseUrl` of the project config file and the files it extends
   (`utils/tsconfig-util.ts`), matched as the compiler matches them. An import whose file is not in the output, a
   package for example, is left as it is. The compiler emits a project with type errors too, so the aliases are
   replaced whatever its exit code, which the command exits with.

---

### `weaver config` (alias: `cfg`)

Inspect the configuration of the application. Every subcommand creates the application without starting it, so the
enabled modules and the application files have defined their config sections (`configSections` of
`@appweaver/common`).

```
weaver config schema [options]
weaver config print
weaver config check
```

#### `weaver config schema`

| Option                     | Description                    | Default                   |
|----------------------------|--------------------------------|---------------------------|
| `-o, --output-path <path>` | Output path of the JSON Schema | `./appweaver.schema.json` |

Writes the JSON Schema of `appweaver.json` (`config/config-schema.ts`): every key under its camelCase name in the
nested object of its section, with its type and default, under `config` and each `environments.<env>`.
`weaver generate` writes the same file from the sections the enabled modules list in their manifests, without creating
the application, so only a section defined outside a module needs `weaver config schema`. The `$schema` of
`appweaver.json` points to it, so the editor knows the sections of the installed module packages too. The
`loggers` of the enabled modules become the suggested keys of `log.levels`, any other name still allowed.

#### `weaver config print`

Prints the environment, then every flattened key sorted by name, with its source and value (`config/config-report.ts`).
The source comes from `configSource(key)` of `@appweaver/common`: `override` (`configOverrides`), `env` (the environment
and the `.env` files), `json` (the `appweaver` config files) or `default`. A value is hidden as `********` when its key
ends with `PASSWORD`, `SECRET`, `TOKEN`, `PRIVATE_KEY`, `CREDENTIALS` or `API_KEY`, or its schema has the `secret: true`
option (`Type.String({ secret: true })`), as is such a property of the entries of a record (`redactRecordSecrets`).
`redactUrlPassword` hides the credentials of the other values and of the strings of an array: the password of a URL, its
parameters with a secret name (`password=`, `?api_key=`) and the value of a `Name: value` header carrying credentials
(`Authorization`, `Proxy-Authorization`, `Cookie` or a secret name). The errors of the sections failing to parse follow
the table, with exit code 1.

#### `weaver config check`

Parses every section and exits with 1, listing the errors, when one is invalid. An error names only the invalid keys
of its section, each with its environment variable and JSON path. Run it in CI for the deployed environment,
`NODE_ENV=prod weaver config check`.

---

### `weaver doctor`

Check the project, printing every check with its status and the command fixing it, exiting with 1 on a failed one.

```
weaver doctor [--no-database] [--json]
```

| Option          | Description                                               | Default |
| --------------- | --------------------------------------------------------- | ------- |
| `--no-database` | Skip the migration status, which connects to the database | checked |
| `--json`        | Print the checks as JSON                                  | false   |

`doctor/doctor-checks.ts` holds the checks that read files only (`checkRuntime`, `checkPackages`, `checkEnvFile`,
`checkGeneratedFiles`, `checkSkill`), `doctor/doctor-command.ts` the ones creating the application (`config`, first,
since it tells whether `@appweaver/data` is enabled) and reading the database (`migrations`, with `planMigrations`, and
`sql-migrations`, with `pendingSqlMigrations` of `migrate/sql-migrations.ts`, the dry run of the SQL migrations). A
check returns `{ name, status: 'pass' | 'warn' | 'fail', message, hint }`; only a `fail` sets the exit code. A new
check is a function of the first file when it reads files only. `checkSkill` compares every file of the skill with
`outdatedSkillFiles` of `@appweaver/skill`, in the `AGENT_DIRS` the package lists, the list `weaver skill sync` writes
to.

---

### `weaver generate` (alias: `g`)

Generate TypeScript types and/or a Prisma schema from resource model files, and the JSON Schema of `appweaver.json`.

```
weaver generate [options]
```

| Option                        | Description                                        | Default                   |
|-------------------------------|----------------------------------------------------|---------------------------|
| `--types`                     | Generate the TypeScript types                      | —                         |
| `--prisma-schema`             | Generate the Prisma schema (and client)            | —                         |
| `--config-schema`             | Generate the JSON Schema of `appweaver.json`       | —                         |
| `--no-config-schema`          | Leave the config schema out of a run without flags | written                   |
| `--model-pattern <pattern>`   | Glob of the model files                            | from config               |
| `--types-path <path>`         | Output path of the types                           | from config               |
| `--prisma-schema-path <path>` | Output path of the Prisma schema                   | from config               |
| `--client-dir <dir>`          | Output directory of the Prisma client              | from config               |
| `--config-schema-path <path>` | Output path of the JSON Schema of `appweaver.json` | `./appweaver.schema.json` |
| `--no-registry`               | Skip registering the model types                   | registered                |
| `--no-prune`                  | Keep the framework models not used                 | pruned                    |
| `--verbose`                   | Verbose output                                     | false                     |

The flags select the outputs; with none it generates all three, the types and the Prisma schema only when
`@appweaver/data` is enabled, so a core application (`samples/loan-calculator`) gets its config schema from `weaver
generate` or `weaver generate --config-schema`, which never loads `@appweaver/data`. The config schema
(`appweaver.schema.json`, like `weaver config schema`) holds the config sections the enabled modules list. The generated
types register every model in the `ResourceRegistry` of `@appweaver/common`, so the factories and `injectService` infer
the model types from a model name, and without any model the file holds only `export {};`. On SQLite a `json` default is
written as the quoted SQL literal `@default(dbgenerated("'{}'"))`, since the migrations of Prisma write a plain JSON
default unquoted. The models come from the project and from the `resources` of the enabled modules. The framework models
are left out unless used: `Role`, `Permission`, `ApiKey`, `OneTimeToken`, `AuthSession`, `ConnectedAccount`, `TwoFactorMethod` and
`TwoFactorRecoveryCode` without an auth model, `File` without a model declaring `files`, `Seeder` without a seeders
directory (`data/resource/utils/prune-util.ts`). The `npm run generate` of `packages/data` passes
`--types --prisma-schema`, `--no-registry` and `--no-prune`, since the registry and the config belong to the application
and data keeps every model.

`loadModels` (`utils/loader-util.ts`) throws a `ModelLoadError` naming the model files failing to load, which
`generate` and `test setup` report with exit code 1, `migration check` with 2 and `migration new` refuses to run on
(`checkSqlDrops` code 2), since a model left out would be dropped from the schema and its table by the next migration.
`generate` and `test setup` run `validateRelations` before writing or removing anything (a relation to an undefined
model included), exiting with 2.

The registry belongs to the application, so a model is registered once: run in a module package (its `package.json` has
the `appweaver.module` field), `weaver generate` never writes the registry, and in an application it leaves out the
models of a module package whose declaration files already augment `ResourceRegistry`, with a warning naming them
(`shipsResourceRegistry` of `utils/loader-util.ts`).

---

### `weaver migrate`

Apply pending database migrations (production / CI).

```
weaver migrate [--no-setup] [--fix-checksums] [--dry-run]
```

Executes `prisma migrate deploy` with `database.migrationUrl` (`migrationUrl()` of `@appweaver/data/config`, the `url`
of `prisma.config.ts`), or `database.url` when not set. It then runs `setupDatabase` of `@appweaver/data/internal`
with the same URL on every database, setting up the TimescaleDB hypertables, the PostGIS geometry triggers and the
full-text indexes, which the application otherwise sets up at startup. Both change only what differs, so an application user finding them
in place runs no DDL, and one finding them out of date fails with `CONFIGURATION_INVALID` (`isPrivilegeError`).
`--no-setup` skips the setup. Between the two it applies the SQL migrations (`cli/migrate/sql-migrations.ts`,
`runSqlMigrations` of `@appweaver/data/internal`, `data/sql-migration/`): the files of `database.sqlDirPath` and of the
`sql` directories of the module manifests, `<version>_<name>[.<database>].sql` and the repeatable `functions/`,
`views/` and `triggers/`, recorded in the `SqlMigration` model (`_sql_migrations`, pruned without a directory), a
versioned file changed after it was applied failing unless `--fix-checksums`. `weaver test
setup|reset` and `weaver migration reset` apply them after the reset.
`weaver migration reset` skips them in a project without a Prisma migration (`localMigrations` of
`migrate/plan-migrations.ts`), whose database then has no table, `_sql_migrations` included.

Prisma has no dry run of `migrate deploy`, so `--dry-run` (`migrate/plan-migrations.ts`) parses the pending migrations
from the output of `prisma migrate status` (all the migrations of `DATABASE_MIGRATIONS_DIR_PATH` on `P1003`, a database
that does not exist) and prints the `migration.sql` of each one. Any other status failure is printed with the exit code
of Prisma. While migrations are pending, that output names neither a failed migration (`P3009` on deploy) nor a database
without a migration history (`P3005` when it has tables), so the plan reads both from the diagnosis of the schema engine
in the debug log of the status (`DEBUG=prisma:migrate:status`), and relies on the output alone when Prisma logs none.

---

### `weaver migration`

Database migration commands for development.

#### `weaver migration new <name>`

Create a new database migration.

```
weaver migration new <name> [--sql] [--database <type>] [--create-only]
```

With `--sql`, creates the SQL migration `<timestamp>_<name>[.<database>].sql` in `database.sqlDirPath` instead.
Otherwise it first fails when the Prisma migration would drop a column or an index a SQL migration created, or
redefines a SQLite table holding a column, an index or a trigger of one (`checkSqlDrops` of
`migration/check-migration.ts`, which `weaver migration check` runs too, `droppedSqlObjects` of data), only warning
with `--create-only`, then executes
`prisma migrate dev --name <name>`, with `--create-only` when given: the migration is created without being
applied, so its `migration.sql` can be edited first (custom SQL Prisma does not generate).
The FTS5 tables of the full-text indexes of SQLite, which the application creates, would be a drift Prisma resets
the database for, so `withExternalTables` (`migration/external-tables.ts`) lists them (`listFullTextTables` of
`@appweaver/data/internal`, with the migration URL) and, when there are any, writes `.weaver-prisma.config.ts`
beside the `prisma.config.*` of the project, importing it and adding them to its `tables.external` (with
`experimental.externalTables`), passes it with `--config` and removes it afterwards. `weaver migration check` does
the same for its diff with the database.
Before `prisma migrate dev`, `recordGeneratedColumns` (`migration/generated-columns-migration.ts`) records the
generated columns the Prisma schema declares, and the indexes on them, in a Prisma migration of their own
(`<timestamp>_generated_columns`, starting with `-- appweaver:generated-columns`), applied with
`prisma migrate deploy`, which checks no drift. `migrate dev` compares the database with a shadow database built from
the Prisma migrations alone, so a column the SQL migration `columns/generated.sql` added is a drift it resets the
database for, and one it would add itself with the expression as a `DEFAULT`, which PostgreSQL refuses. The statements
are those of the SQL migration (`declaredColumnStatements` of `generate/generate-index-migrations.ts`), compared with
the last such migration, so it is written again only for a new or changed column or index. The models are the ones
`checkSqlDrops` loaded, since a process loads them once. A migration `prisma migrate deploy` cannot apply (a database
without the tables of the models) is removed and marked as rolled back with `prisma migrate resolve --rolled-back`,
since Prisma recorded it as failed and would refuse every later migration with `P3009`. It then fails when the schema declares a column otherwise
than `prisma db pull` reads it, a schema generated before `weaver migrate`. Expression indexes on anything but a
generated column are not introspected by Prisma, and need none of this.

#### `weaver migration check`

Check whether the models need a new migration, printing the SQL `weaver migration new` would create.

```
weaver migration check [options]
```

| Option                      | Description                        | Default     |
|-----------------------------|------------------------------------|-------------|
| `--model-pattern <pattern>` | Glob of the model files            | from config |
| `--no-prune`                | Keep the framework models not used | pruned      |

`migration/check-migration.ts` builds the Prisma schema from the models with `buildPrismaSchema` (the content
`generatePrismaSchema` writes), so a schema file out of date with the models is told apart, writes it to a temporary
file and runs `prisma migrate diff --from-config-datasource --to-schema <file> --script --exit-code`. The database
stands for the migrations, since Prisma diffs a migrations directory only with a shadow database URL, so the check
first fails on pending migrations (`planMigrations`). A project without a migration and a database is compared
`--from-empty`. It exits with `0` (no migration needed), `1` (needed, the SQL is printed) or `2` (the check cannot
run), like `diff`.

On a database the application does not manage (`isDatabaseManaged()` of `@appweaver/data/config`: `database.managed`
off, or `database.schemaSource: 'database'`) the command runs `checkDrift` of `migration/check-drift.ts` instead, with
the same exit codes. With the models, it diffs the database with their schema, reads the tables and enums the script
would drop that the schema does not declare (`unknownObjects`, the names qualified with their schema on PostgreSQL and
SQL Server, as `tables.external` takes them), and diffs again with them as external tables and enums
(`withExternalTables`), so only a difference of a table the application has a model of is left. With the schema read
from the database, it diffs the schema file with the database. It neither plans the migrations nor reads the
migrations directory, which belong to the managing application.

`managesDatabase(command)` of `utils/package-util.ts` refuses `weaver migrate`, `weaver migration new|verify|reset`
and `weaver seed` on such a database, reading the config without discovering the modules. `weaver generate` reads the
schema with `introspectPrismaSchema` (`prisma db pull`) for `schemaSource: 'database'`, runs `prisma validate`
instead of `prisma generate` with `database.clientModule`, and writes no index migration when the database is not
managed. `weaver test setup|reset` are never refused, and leave the database alone only for an introspected schema.

#### `weaver migration verify`

Verify a fresh deployment: every Prisma migration, the SQL migrations, the database setup and every seeder on an
empty scratch database.

```
weaver migration verify [options]
```

| Option                 | Description                                          | Default                    |
|------------------------|------------------------------------------------------|----------------------------|
| `--build-project`      | Build the project before verifying                   | false                      |
| `-p, --project <path>` | TypeScript project config file of `--build-project`  | `tsconfig.build.json`      |
| `--database-url <url>` | URL of an empty scratch database                     | a temporary file on SQLite |
| `--no-seed`            | Verify the migrations alone, without the seeders     | seeders run                |
| `--reset`              | Reset the scratch database of `--database-url` first | false                      |

`weaver seed` always runs after every migration, with the Prisma client and the code of today, and neither the tests
(`weaver test setup` builds one `init_test` migration from the models and runs no seeder) nor an existing deployment
(its seeders ran long ago) replay that path, so a seeder a later migration broke fails on a new deployment only.
`verifyDeployment` (`migration/verify-migration.ts`) replays it in one process:

- The scratch database is `--database-url`, or `file:<tmpdir>/weaver-verify-*/verify.db` on SQLite, removed
  afterwards. A database server needs the URL, since the command drops none. A URL of the database of
  `database.url` or `migrationUrl()` is refused, compared by server and name (`databaseIdentity`: another user,
  password, option or address of `localhost` is the same database), like one of another database type.
- Prisma runs with `.weaver-verify.prisma.config.ts`, written beside the config of the project, which it imports,
  passed with `--config` and removed afterwards (like `withExternalTables`). It reads the URL from
  `WEAVER_SCRATCH_DATABASE_URL`, so the credentials are never written to a file a stopped command would leave
  behind: `DATABASE_URL` would not do, since the `.env.<environment>` file of the project overrides it, and the value
  is in base64, since the config loader expands the `$` references of every variable.
- Only the database is a scratch one: the seeders run with the other providers of the project (storage, queue,
  mail), like `weaver seed`.
- A given database must have no migration applied (`planMigrations` with the config: `up-to-date` or `managed`
  fails), unless `--reset` runs `prisma migrate reset --force` instead of `prisma migrate deploy`, after
  `setAiDangerousActionConsent`.
- `runSqlMigrations`, `runDatabaseSetup` and `createSeeder` run with `DATABASE_URL` and `DATABASE_MIGRATION_URL`
  overridden (`configOverrides`), restored afterwards.
- The seeders run with `autoSeed: false` and `seed()`, so the seeder is closed when one fails.
- `--build-project` (`-p, --project <path>`) builds the project first, like `weaver seed`; the `verify` script of a
  scaffolded project (`scripts.verify` of the `data` module, and of every sample with a database) passes it on Node.

It exits with the code of the failing step, `0` when every step ran.

#### `weaver migration reset`

Reset the database (drops all data and re-applies migrations). Allowed only in the `dev` and `test` environments
unless `--force` is passed.

```
weaver migration reset [options]
```

| Option        | Description                                  | Default |
|---------------|----------------------------------------------|---------|
| `-y, --yes`   | Skip the confirmation prompt                 | false   |
| `-f, --force` | Force reset for non-development environments | false   |

Executes `prisma migrate reset` (with `--force` when `-y` or `-f` is passed), then applies the SQL migrations, unless
the project has no Prisma migration yet.

Every `weaver migration` and `weaver test` command calls `setAiDangerousActionConsent` before `prisma migrate dev` or
`prisma migrate reset`, giving Prisma the consent of `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` for an AI agent
unless `DATABASE_AI_DANGEROUS_ACTIONS_ENABLED` is `false`. Call it before any new Prisma command that may lose data.

---

### `weaver module` (alias: `mod`)

Add and remove the optional modules of `@appweaver/create` (`data`, `web`, `redis`, `queue`, `scheduler`, `mailer`,
`sms`, `s3`, `payments`, `blockchain`, `messaging`, `templates`, `locales`, `timeseries`, `telemetry`, `realtime`, `ai`, `mcp`, `docker`, `kubernetes`, `release`) in the current project, with the scaffold templates
of `@appweaver/create/scaffold`, install module packages, and create local modules.

```
weaver module list                         (alias: ls)
weaver module new <name> [--dry-run]
weaver module add <modules...> [options]
weaver module remove <modules...> [options] (alias: rm)
```

| Option              | Description                                                  | Default   |
|---------------------|--------------------------------------------------------------|-----------|
| `--database <type>` | `add` only: the database of the `data` module                | `sqlite`  |
| `--release-platform <name>` | `add` only: the pipeline of the `release` module (`github`, `gitlab`, `none`) | `github` |
| `--no-install`      | Skip the installation of the dependencies                    | installed |
| `--dry-run`         | Print the file changes without applying them                 | false     |
| `-f, --force`       | `add` only: overwrite the existing files instead of skipping | false     |
| `--verbose`         | Verbose output                                               | false     |

`add` ends with the next steps of the added modules (`moduleNextSteps` of `@appweaver/create/scaffold`), what they
leave to do by hand: one `weaver generate` and `weaver migration new add_<modules>` step for the modules declaring
`migrates` (what they add to the database: `data`, `web`, `payments`, and `blockchain` and `messaging` when `data` is
enabled, their `migratesWith`), then the `nextSteps` of each module (the seeders of `web`, the Stripe keys of `payments`, the network
and wallet keys of `blockchain`, the mailbox of `messaging`, the series tables of `timeseries`, the job token permission or the
pipeline of `release`). A new scaffold module with
models or tables of its own declares `migrates`. `remove` ends with `moduleRemovalSteps`: the migration dropping what
the removed modules added, or, with `data`, that the database keeps its tables. `create-appweaver` prints the same
steps with its last line, the migration named `init` and without `weaver generate` when it ran it.

`add` brings in the required modules too, `remove` refuses to remove a module a remaining one requires. Removing a
module deletes its files (the whole `templates/`, `locales/` or `database/` directory, the Docker files) and reverts its
config values (of `appweaver.json` or `appweaver.yml`) and packages; in `src/` and `database/seeders/` it deletes only the unchanged files of `web`
(the `User` resource and its admin seeder), keeping the changed ones with a warning, like a changed base file a module
replaced (the e2e test of `web`). Removing `data` warns of the files written in `database/migrations/` and
`database/seeders/` it deletes with `database/` (the `projectDirs` of the module). With `--database` and no `data`
added, `add` reports the option as ignored, and so it does for `--release-platform` without `release`, refusing either
option once its module is enabled. The enabled modules are read from the project's
dependencies, and for `locales`, `docker`, `kubernetes` and `release` from the `locales/` directory, the `Dockerfile`,
`chart/Chart.yaml` and `.releaserc.yml`, whose last plugin gives the release platform. Removing `docker` or `release`
keeps a changed `.gitattributes` or `.gitlab-ci.yml` with a warning.

`new <name>` creates a local module in `<APP_SOURCE_PATH>/modules/<name>/` (`module/local-module.ts`), enabled by
`APP_MODULES_PATTERN`: `module.ts` (the manifest, with its `loggers` and commented `providers` and `services`),
`config.ts` (the section
named after the camelCase of the name, `audit-log` → `auditLog`, with an `ENABLED` key) and `main.ts`. The name must be
kebab-case, and the command fails without writing anything when a file of the module exists. `--dry-run` prints the
files.

`add` also takes package names (`module/package-module.ts`): a name that is not a scaffold module, with a scope, a `-`
or a `/`, is a package (any other name is a scaffold module, so a typo is reported as unknown). The packages are
installed with `npm install --ignore-scripts <packages...>` (`bun add` on Bun), so
their install scripts never run, then each is described from the manifest of the `appweaver.module` field of its
`package.json`: the providers it brings, selected in the provider key of their contract, and the modules it requires.
A package without the field or a valid manifest is reported as not a module. With `--dry-run` the command prints the
install command instead, and with `--no-install` it only adds the packages to `package.json` and the lockfile
(`--package-lock-only`, `--lockfile-only` on Bun). A manifest is marked with `Symbol.for('appweaver.module')`, so
`isModule` recognizes it
whichever copy of `@appweaver/common` defined it.

---

### `weaver openapi` (alias: `oa`)

Generate the application's OpenAPI specification schema. Creates the application without starting it.

```
weaver openapi [options]
```

| Option                     | Description                                    | Default          |
|----------------------------|------------------------------------------------|------------------|
| `-o, --output-path <path>` | Output path of the OpenAPI specification       | `./openapi.json` |
| `--format <format>`        | Format of the specification (`json` or `yaml`) | `json`           |

With `--format yaml` and the default output path, the specification is written to `./openapi.yaml`. Fails with a message
when the `@appweaver/web` module is not installed or disabled.

---

### `weaver resource new`

Create the files of a resource (`resource/resource-files.ts`), the same files the skill describes for a model.

```
weaver resource new <name> [--no-service] [--no-routes] [--no-policy] [--dry-run]
```

`resourceFiles` returns the files of the name (kebab-case and singular, the model name its PascalCase), the four of
`skill/GUIDELINES.md` by default, refusing the routes without the service they call, and `writeResourceFiles` refuses
an existing file. The routes leave their path to `createRoutes` (the plural of the model name), and are left out with a
warning when `@appweaver/web` is not enabled; without `@appweaver/data` the command fails (`discoverProjectModules`). A change of the conventions of a
resource (`createRoutes`, `createPolicy`) is reflected in its templates.

---

### `weaver routes`

Print every route, realtime event and MCP tool of every model, with its access and cache, then the other routes.

```
weaver routes [--model <name>] [--json]
```

Creates the application without starting it (`routes/routes-command.ts`), reads the routes the server registered with
their resolved config and the security of their schema (`HttpServer.routes()` of `@appweaver/web`, recorded by an
`onRoute` hook, `server/route-registry.ts`) and the `events` and `mcp` of the routes config of every model and view
(`routes/routes-report.ts`). A resource route belongs to the resource routes of its model whose prefix
(`resourceRoutesPrefix` of `@appweaver/web`, the one `createServer` registers them under) is the longest one of its URL,
so the routes of a view are a section of their own. The access of an event or a tool is resolved with `routeAccess` of
`@appweaver/web`, in the order `@appweaver/realtime` and `@appweaver/mcp` use, and the cache of a route from its
`cache` (`{ ttl, scope }`) and the `cache` config. Fails with a message when the `@appweaver/web` module is disabled.

---

### `weaver run` (alias: `r`)

Run a one-shot task with the application, by its name or its file, or list the tasks without one.

```
weaver run
weaver run <task> [args...]
```

A task is the default export of a file created with `createTask` of `@appweaver/core` (`task/create-task.ts`): its
`run` function and the optional `name`, `description`, `arguments` and `options`, whose values are typed from their
declarations. A plain default function, `(args: string[]) => number | void`, is wrapped into a task receiving the raw
arguments, and a file exporting neither is a helper, skipped (`run/load-tasks.ts`).

- **By name**: `weaver run reports:daily` finds the task in `APP_TASKS_DIR_PATH` (`<srcPath>/tasks`, the build output
  on Node) and the `tasks` directories of the enabled modules, named by its `name` or its path (`reports/daily.ts` is
  `reports:daily`). A task of the application replaces a module task of the same name, any other duplicate fails.
- **By file**: a target with a directory or a script extension, a `.ts` path running from the build output on Node.
- **List**: `weaver run` without a task prints the tasks with their descriptions and modules, and the failed files.

The arguments after the task are passed through to a Commander command built from its declarations
(`run/parse-task-args.ts`), so `weaver run <task> --help` shows its usage, and a camelCase option is its kebab-case
flag. A task declaring no `arguments` or `options` takes any, read from `argv`. The values fill the `arguments` in the
order of their keys, so a `TaskError` rejects an integer key, a required argument after an optional one or with a
`default`, and a variadic one before the last.

The application is created without starting it, its server, health listener and scheduled jobs forced off, and is
started only once the arguments parse. A task logs like the application, on stderr (`LOG_STREAM=stderr` unless
set), the other commands keep the framework logs silent (`WEAVER_CLI`), both set by `setCliLogEnv` of
`utils/cli-env.ts`, the first import of `weaver.ts`. The command exits with the number the task returns (`0` otherwise,
`1` when it throws).

---

### `weaver seed` (alias: `sd`)

Seed the database with initial data.

```
weaver seed [options]
```

| Option                 | Description                                                | Default               |
|------------------------|------------------------------------------------------------|-----------------------|
| `--build-project`      | Build the project before seeding                           | false                 |
| `-p, --project <path>` | TypeScript project config file used by `--build-project`   | `tsconfig.build.json` |
| `--seeders-dir <dir>`  | Seeders directory                                          | from config           |
| `--continue-on-error`  | Continue on seeder errors                                  | false                 |
| `--fix-warnings`       | Fix seeder warnings (deleted files, a changed one if strict) | false               |
| `--dry-run`            | Print the pending seeders and the warnings to fix          | false                 |

The seeders of the enabled modules run first, each recorded under its module name (`billing/1-plans`), then the
seeders of the application. A missing seeders directory is skipped with a warning (its recorded seeders are not
reported as deleted), and only no accessible directory at all stops the command. With `--dry-run` (the `dryRun` of
`createSeeder`), the `Seeder` lists the pending seeders without importing them, and reports the warnings and the fixes
it would make without writing to the database. It reads the recorded seeders in one query, and on a dry run of a
database not migrated yet (`P1003`, `P2021`) lists every seeder as pending.

A seeder runs once, recorded in `_seeders` with the checksum of its file (the build output on Node). Since the
seeders run after every migration, one that already ran is edited whenever the models change, so a changed checksum
is not an anomaly: the `Seeder` records the new one with a line of output and does not run the seeder again. With
`database.seedersStrictChecksums` (the `strictChecksums` of `createSeeder`) it warns instead, on every run until
`--fix-warnings` records it. A seeder is recorded under its file name, so a renamed one is a new seeder.

Unless it is a dry run, `seed()` runs the seeders in `withDatabaseLock` (`data/utils/lock-util.ts`, shared with the
SQL migrations) with the `appweaver:seeders` lock, held by a transaction of its own while the seeders run on the
other connections. The recorded seeders are read once the lock is held, so the second of two runs started together
(two instances of a deployment) finds the seeders of the first one recorded and executes none. SQLite has no lock.

---

### `weaver start` (alias: `s`)

Start the application.

```
weaver start [options]
```

| Option                 | Description                                          | Default               |
|------------------------|------------------------------------------------------|-----------------------|
| `-w, --watch`          | Watch mode — recompiles and restarts on file changes | false                 |
| `-p, --project <path>` | TypeScript project config file used in watch mode    | `tsconfig.build.json` |

- **Normal mode**: `node <APP_BUILD_PATH>/<APP_MAIN_FILE_PATH>` (`./dist/src/main.js` by default), or `bun` for the Bun
  runtime. The command exits with the exit code of that process (`process.exitCode` in the action), so a failed start
  fails the command. A `SIGTERM` of the command is handed to that process (`forwardTermination` of `runProcess`, the
  command replacing its shell with `exec`), and the command ends with it: a container stops its main process only,
  which is the command once `start.sh` has replaced itself with it (`exec`). Not `SIGINT`, which a terminal sends to
  both, and not on Windows.
- **Watch mode**: `tsc --watch` of the project's TypeScript (`start/tsc-watcher.ts`, which reads the start and the
  result of every compilation from its output), with alias resolution and server restart on each successful build, and
  on every change in the template and translation directories (`TEMPLATE_PATH`, `LOCALE_PATH`) while the last build
  succeeded. A compiler stopping by itself (a config file that does not exist) stops the command with its exit code. The Bun
  runtime runs the TypeScript sources directly and restarts on every change in `APP_SOURCE_PATH`, `TEMPLATE_PATH` and
  `LOCALE_PATH`. A burst of changes restarts the server once, and a directory that does not exist is not watched.

---

### `weaver lint` and `weaver format`

```
weaver lint [--fix] [patterns...]
weaver format [--check] [patterns...]
```

Run the ESLint (`.` by default) and the Prettier (`./**/*.ts` by default, `--write` unless `--check`) of the project's
`@appweaver/tooling`, resolved by its `toolBin` from the package itself, with `node` (`tooling/run-tool.ts`).

---

### `weaver test` (alias: `t`)

Without a subcommand, runs the tests: the Jest of `@appweaver/tooling` on Node (`--e2e` with
`test/e2e/jest.e2e-config.json` and the JUnit report `e2e.xml`, `--coverage`, `-w, --watch`, the patterns passed on),
`bun test ./test/unit` or `./test/e2e` on Bun, with the `--preload` of `test/e2e/support/preload.ts` setting up and
tearing down the test environment (`tooling/tooling-commands.ts`), with `NODE_ENV=test` unless the shell
set it (`shellEnv` of `@appweaver/common`, the environment before the `.env` files were loaded, since the `NODE_ENV=dev`
of a `.env` file would run them with the config of development). Its subcommands set up the test
environment: `setup`, `reset`, and `teardown`, all run with `NODE_ENV=test`.

#### `weaver test setup`

Set up a temporary test database and storage directory.

```
weaver test setup [options]
```

| Option                        | Description                    | Default     |
|-------------------------------|--------------------------------|-------------|
| `--temp-dir <dir>`            | Temporary directory            | `./temp`    |
| `--model-pattern <pattern>`   | Glob of the model files        | from config |
| `--prisma-schema-path <path>` | Prisma schema output path      | from config |
| `--client-dir <dir>`          | Prisma client output directory | from config |
| `--migration-name <name>`     | Initial migration name         | `init_test` |
| `-f, --force`                 | Reset any database             | false       |
| `--verbose`                   | Verbose output                 | false       |

Steps: loads the models and checks their relations (exit code 1 or 2, the temp dir left as it is) → removes temp
dir → creates storage dir → generates schema → resets the test database (`prisma migrate reset --force`, since a
database server keeps the tables of the last run) → runs initial migration. The storage, schema, and client paths must
lie inside the temporary directory, and the database must be a test one (`assertTestDatabase`): an SQLite file inside it,
or a name with the word `test` or `e2e`, unless `--force` is passed.

#### `weaver test reset`

Reset test database contents and/or file storage without tearing down the directory.

```
weaver test reset [options]
```

| Option             | Description         | Default  |
|--------------------|---------------------|----------|
| `--database`       | Reset database      | —        |
| `--storage`        | Reset file storage  | —        |
| `--temp-dir <dir>` | Temporary directory | `./temp` |
| `-f, --force`      | Reset any database  | false    |
| `--verbose`        | Verbose output      | false    |

With no flags, resets **both** database and storage. The database is reset with `prisma migrate reset`, which Prisma
refuses to run for an AI agent without the user's consent, which the command gives unless
`DATABASE_AI_DANGEROUS_ACTIONS_ENABLED` is `false` (see `weaver migration`).

#### `weaver test teardown`

Remove the temporary test directory entirely.

```
weaver test teardown [options]
```

| Option             | Description         | Default  |
|--------------------|---------------------|----------|
| `--temp-dir <dir>` | Temporary directory | `./temp` |
| `--verbose`        | Verbose output      | false    |

The test database of a server (PostgreSQL, MySQL, SQL Server) is kept, since `weaver test setup` resets it.

---

### `weaver skill`

Manage the AI agent skill files of the project.

```
weaver skill sync [--dry-run]
```

`sync` copies the skill of the project's `@appweaver/skill` dev dependency (`SKILL.md`, `GUIDELINES.md` and
`references/`) into the `skills/appweaver/` of every agent directory the project has (`.claude`, `.junie`, `.kiro`,
`.pi`, `.github`, `.opencode`, `.agents`), replacing the files of the previous version (`syncSkill` of
`@appweaver/skill`). The project's own `AGENTS.md` or `CLAUDE.md` is never touched. Without the package it exits with 1,
naming the install command. `weaver upgrade` runs it after the packages are installed, unless `--no-skill`, and
`npm create @appweaver` adds the package with the agent files of `--agent`.

---

### `weaver upgrade` (alias: `up`)

Upgrade Appweaver packages in the current project.

```
weaver upgrade [packages...] [options]
```

| Argument      | Description                                                                                                              | Default                               |
|---------------|--------------------------------------------------------------------------------------------------------------------------|---------------------------------------|
| `[packages…]` | One or more package names to upgrade (e.g. `@appweaver/core @appweaver/cli`). Only `@appweaver/*` packages are upgraded. | All installed `@appweaver/*` packages |

| Option                       | Description                                                                           | Default  |
|------------------------------|---------------------------------------------------------------------------------------|----------|
| `--no-companions`            | Skip upgrading the companion packages (Prisma and its adapters, TypeBox, TypeScript). | upgraded |
| `--tooling`                  | Also upgrade the tooling packages outside `@appweaver/tooling` (`@types/bun`).        | false    |
| `--no-skill`                 | Skip upgrading AI agent skill files in agent directories (`.claude`, `.agents`, …).   | upgraded |
| `--target-version <version>` | The version to upgrade the packages to.                                               | `latest` |
| `--dry-run`                  | Print the packages that would be upgraded without installing them.                    | false    |
| `-f, --force`                | Force upgrade despite `peerDependency` version mismatches.                            | false    |
| `--verbose`                  | Print verbose output.                                                                 | false    |

The companion packages the project already has are bumped to the exact versions in the `scaffoldDependencies` of the
target `@appweaver/cli` release (`npm view` / `bun info`), in the same install as the `@appweaver/*` packages so the
peer ranges resolve together. Missing packages are never added and newer ones never downgraded, except the replacement
of a package in `REPLACED_PACKAGES` of `upgrade/replaced-packages.ts` (`typebox` for `@sinclair/typebox`), which
`checkPackages` of `weaver doctor` reports too. A failed lookup falls back to upgrading only the `@appweaver/*` packages.

npm refuses to move packages requiring each other as peers to a later major version, since the installed ones require
the old one. When every `@appweaver/*` package of the project is upgraded to a later major (`isMajorUpgrade`),
`upgradePackages` installs them with `--legacy-peer-deps`, then runs a plain `npm install`, which fails on a conflict of
the new versions.

---

## `weaver-client`

All commands are available via `weaver-client <command>`. The program takes `-v, --version` and `-h, --help`.

---

### `weaver-client generate` (alias: `g`)

Generate TypeScript types and/or a typed client class from an OpenAPI v3 schema.

```
weaver-client generate <schema-path> [options]
```

`<schema-path>` accepts a local file path, relative or absolute (including a Windows drive path such as
`C:\api\openapi.json`), or a URL (`http://`, `https://`, `file://`). The schema may be JSON or YAML.

| Option                     | Description                                                                                  | Default                   |
|----------------------------|----------------------------------------------------------------------------------------------|---------------------------|
| `--types-only`             | Generate TypeScript types only, skip client class generation                                 | false                     |
| `--client-only`            | Generate the client class only, importing the types of `--types-path` (required with it)     | false                     |
| `-o, --output-path <path>` | Output path of the client and its types, written into one file                               | `./generated/client.ts`   |
| `--types-path <path>`      | Output path of the types, written into a file of their own the client imports                | same as `--output-path`   |
| `--client-name <name>`     | Custom name for the generated client class                                                   | derived from schema title |
| `--framework <framework>`  | Framework for the generated client class (`fetch`, `angular` or `react`)                     | `fetch`                   |
| `--no-types`               | Generate an untyped client class, without the TypeScript types                               | typed                     |
| `--no-comments`            | Generate the types without the descriptions and the constraints of the schema as doc comments | with comments             |

The client and its types are written into the one file of `--output-path`, the one output of the command. A
`--types-path` naming another file writes the types there instead, the client importing and re-exporting them, and
`--client-only` needs it (or `--no-types`), since a client alone has no types to refer to in its own file. `paths` holds
every route, in the compact form of `RouteConverter` (`generators/types/route-types.ts`): the members typed `never` left
out, the responses of one media type written with the helpers it declares (`JsonResponse`, `ProblemResponse`,
`ContentResponse`, `EmptyResponse`, renamed with a `_` for a schema of their name) and the error responses two
operations share declared once (`ErrorResponses1`, ...), the parameters, the bodies and the arguments printed on one
line for Prettier; the types of a resource equal to another one are derived from it (`Partial<Create>`, `Omit<Single,
...>`, `generators/types/derived-types.ts`); a resource client lists its omitted or its used operations
(`{ only: [...] }`), whichever is shorter, and the file and time series operations of a model without them are left out
by `InapplicableOperations` of the runtime.

**Example:**

```bash
# Generate types + client from a local OpenAPI file
weaver-client generate ./openapi.json --output-path ./src/generated/client.ts

# Generate types only from a running server
weaver-client generate http://localhost:3000/openapi.json --types-only --output-path ./src/types/api.ts

# Separate output paths with a custom class name
weaver-client generate ./openapi.json \
  --output-path ./src/client.ts \
  --types-path ./src/types/api.ts \
  --client-name CmsApiClient
```

**Typical workflow with an Appweaver API:**

```bash
# 1. Export the API's OpenAPI spec
weaver openapi --output-path ./openapi.json

# 2. Generate the typed client
weaver-client generate ./openapi.json --output-path ./generated/client.ts
```

```ts
// 3. Use the generated client
import { createClient } from './generated/client';

const client = createClient({
  baseUrl: 'http://localhost:5000',
  auth: { apiKey: 'myApiKey' }
});
const users = await client.user.query({ filter: { enabled: true } });
```

**Runtime client authentication strategies:**

| Strategy   | Config shape                                       | Notes                                     |
|------------|----------------------------------------------------|-------------------------------------------|
| JWT Bearer | `{ jwt: string \| JwtAuthConfig \| AuthFn }`       | Optional refresh token support            |
| API Key    | `{ apiKey: string \| ApiKeyAuthConfig \| AuthFn }` | Configurable header (default `X-Api-Key`) |
| HTTP Basic | `{ basic: string \| BasicAuthConfig \| AuthFn }`   | Base64-encodes username:password          |

**Generated module clients and their operations:**

| Client            | Key operations                                                                                                                                                         |
|-------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `ResourceClient`  | `find`, `query`, `aggregate`, `create`, `update`, `replace`, `delete`, `export`, `uploadFiles`, `deleteFiles`, `bulkCreate`, `bulkUpdate`, `bulkReplace`, `bulkDelete` |
| `AuthClient`      | `login`, `logout`, `refresh`, `changePassword`, `exchangeToken`, `me`                                                                                                  |
| `AccountClient`   | `sendVerifyEmail`, `verifyEmail`, `verifyEmailRedirect`, `sendResetPassword`, `resetPassword`, `sendVerifyPhone`, `verifyPhone`                                        |
| `TwoFactorClient` | `challenge`, `verify`, `listMethods`, `enableMethod`, `orderMethods`, `disableMethod`, `setupTotp`, `confirmTotp`, `generateRecoveryCodes`                             |
| `PaymentsClient`  | `setupPaymentMethod`, `setDefaultPaymentMethod`, `removePaymentMethod`, `subscribe`, `subscribeCheckout`, `cancelSubscription`, `resumeSubscription`, `changePlan`, `portal`, `refund`, `capture`, `cancel`, `sync` |
| `HealthClient`    | `check`, `ready`, `metrics`                                                                                                                                                     |
| `FilesClient`     | `public`, `protected`                                                                                                                                                  |
| `RealtimeClient`  | `subscribe`, `on`, `observe`, `send`, `emit`, `connect`, `disconnect`, `onStateChange`, `onError`                                                                      |

The `raw` of every module client (`BaseModule.rawClient`) is a view of it (`Object.create`) with `rawResponses` set,
which makes `BaseModule.sendRequest` resolve to the `{ data, error, response }` of the request instead of its data. An
operation reading the raw response itself (`export`, the downloads of `FilesClient`, the 503 of `HealthClient`) checks
`rawResponses` to resolve it. `RawModuleClient<Client, Interface>` types the view by the operations of the interface of
the client, never by its keys, which would hold `raw` itself. `AngularClient` wraps the view as it wraps the client, so
its operations return observables.

The `react` framework generates the fetch client, and the bindings `createReactClient` of `@appweaver/client/react`
(`clients/react-client.ts`) creates for it: `ClientProvider`, `useClient`, `useApi` and `createApi`. `createQueryApi`
maps every own property of a client: a module client (a `BaseModule` with a `raw`, so not the realtime client) into
its operations, read from the prototypes of its class, and a function (a custom route) into one operation. An operation
named in `QUERY_OPERATIONS` of `constants.ts` is a query, as is a custom route the generator lists in `customQueries`
(the `GET` ones); every other one is a mutation. A new reading operation of a module client is added to
`QUERY_OPERATIONS`. The types (`QueryApi`, `ModuleApi`) map the same operations, so an operation a client omits is
omitted there too.

- **Keys**: the `keyPrefix`, the name of the property, the name of the operation, then the arguments of the call without
  the trailing `undefined` ones. An infinite query has `'infinite'` before its arguments, since its cache holds pages.
- **Cancellation**: the request options are not at the same position in every operation (`querySeries(id, query?,
  options?)`), so the query calls the operation on `BaseModule.withSignal(signal)`, a view of the module client
  (`Object.create`, as `raw`) whose requests carry the signal unless their options have one. A custom route takes its
  options first, which the signal is added to.
- **Invalidation**: the `onSuccess` of `mutationOptions` awaits the `onSuccess` it was given, which may store what the
  queries are fetched again with (the token of a login), then invalidates the path key of the module client through
  the `client` of the mutation context (TanStack Query 5.89, the minimum of the peer range), not awaited. The
  operations changing who is signed in (`login`, `exchangeToken`, `verify`) invalidate the key prefix instead, every
  query of the client, and `logout` resets it, since an invalidated query keeps the data of the user signed out when
  it fails to be fetched again. The downloads (`export`, `public`, `protected`) and the custom routes invalidate
  nothing.
- **Module clients** are recognized by their shape (`raw` and `withSignal`), not by `instanceof BaseModule`, and the
  walk of the prototypes ends at the one owning `withSignal`: a client created by another copy of the library (its
  CommonJS build beside the ESM one) extends another `BaseModule`.
- **File versions**: `fileVersions` and `deleteFileVersions` take the type of their records as a type argument, whose
  default the type of the method alone loses, so `ModuleOperation` types them by the files of the upload or the delete
  of files of the resource.
- **Dependencies**: `react` and `@tanstack/react-query` are optional peers, imported by `clients/react-client.ts` only,
  which the main entry never exports. The context is created by the first component using it, not by
  `createReactClient`, so a server component can import the generated bindings for `createApi`. The provider and the
  hooks fail with what to do there (`assertClientComponent`), the React of a server component having no `useState`.
- **Generated imports**: the types the generated client imports (`ClientConfig`, `ClientRouteErrorCode`) are marked
  `type`, which the `verbatimModuleSyntax` of the Vite templates requires.

---
