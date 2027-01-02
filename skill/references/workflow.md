# Common tasks

The commands of the daily work on a project: build, start, generate, migrate, seed, OpenAPI, config, tasks, upgrade,
modules, tests, format and lint. Every option is in [cli.md](./cli.md).

## Build application

```sh
weaver build
weaver build --project tsconfig.build.json  # path to tsconfig build file
```

## Start application

```sh
weaver start                          # production
weaver start --watch                  # development (restarts on source, template and translation changes)
weaver start --project tsconfig.json  # path to tsconfig file
```

## Generate types and schema

```sh
weaver generate                   # everything: types, Prisma schema and config schema
weaver generate --types           # TypeScript types only
weaver generate --prisma-schema   # Prisma schema only
weaver generate --config-schema   # appweaver.schema.json only, no @appweaver/data needed
weaver generate --no-prune        # keep the framework models the project does not use
```

The framework models are generated only when used: `Role`, `Permission`, `ApiKey`, `OneTimeToken`,
`AuthSession` and `ConnectedAccount` with an auth model, `File` when a model declares `files`, `Seeder` when the seeders directory exists.

## Run database migrations

```sh
weaver migrate                        # run pending migrations and SQL migrations, then set up the hypertables, geometry triggers and full-text indexes
weaver migrate --dry-run              # print the pending migrations and their SQL, without applying them
weaver migration check                # check if the models need a new migration, print its SQL (exit code 1)
weaver migration new <name>           # create a new migration
weaver migration new <name> --sql     # create a SQL migration of database/sql (triggers, views, expression indexes)
weaver migration verify               # apply every migration and seeder to an empty scratch database (npm run verify)
weaver migration reset                # reset database (prompts confirmation)
weaver migration reset --yes --force  # force reset, skip confirmation
```

The SQL Prisma does not generate goes into `database/sql/<version>_<name>[.<database>].sql` and the repeatable
`functions/`, `views/` and `triggers/`, applied once by `weaver migrate` after the Prisma migrations (see
[database.md](./database.md#sql-migrations)).

## Seed the database

```sh
weaver seed                                                # run seeders
weaver seed --build-project                                # build project first, then run seeders
weaver seed --build-project --project tsconfig.build.json  # tsconfig file used for the build
weaver seed --continue-on-error                            # continue if a seeder throws error
weaver seed --fix-warnings                                 # fix the warnings: a missing seeder, a changed one with strict checksums
weaver seed --dry-run                                      # print the pending seeders, without running them
```

A seeder runs once, under a lock of the database two runs take in turn; changed afterwards, it only has its new
checksum recorded. The seeders always run after every migration, so keep them working with the current models and
check it with `npm run verify` (`weaver migration verify`) in CI (see [patterns.md](./patterns.md#writing-a-seeder)).

## Generate OpenAPI specification

```sh
weaver openapi                                         # generate schema to ./openapi.json
weaver openapi --output-path ./generated/openapi.json  # generate schema to a custom path
weaver openapi --format yaml                           # generate schema in yaml format (./openapi.yaml)
```

## Inspect the configuration

```sh
weaver config schema               # JSON Schema of appweaver.json from the enabled modules (./appweaver.schema.json)
weaver config print                # every key with its source (override, env, json, default), the secrets hidden
NODE_ENV=prod weaver config check  # validate every section, exit 1 listing the invalid keys (run in CI)
weaver doctor                      # check the packages, .env, config, generated files, migrations and skill
```

The `$schema` of `appweaver.json` points to `./appweaver.schema.json`, which `weaver generate` writes from the config
sections the enabled modules list (rerun it after adding a module), and `weaver config schema` also for a section of an
application file outside a module. See
[configuration.md](./configuration.md#inspecting-the-config).

## Run a one-shot task

```sh
weaver run                              # list the tasks of src/tasks/ and the modules
weaver run orders:count Pending         # run a task by its name with the arguments, then exit
weaver run orders:count --help          # the arguments and options of a task
```

## Upgrade Appweaver packages

```sh
weaver upgrade                                 # upgrade all @appweaver/* packages to latest
weaver upgrade @appweaver/core @appweaver/cli  # upgrade specific packages
weaver upgrade --target-version 1.2.3          # upgrade to a specific version
weaver upgrade --no-skill                      # skip upgrading AI agent skill files (.claude, .agents, …)
weaver upgrade --force                         # force upgrade despite peerDependency mismatches
weaver upgrade --no-companions                 # skip the companion packages (prisma, typebox, typescript, …)
weaver upgrade --tooling                       # also upgrade @types/bun (eslint, jest, prettier come with @appweaver/tooling)
weaver upgrade --dry-run                       # print the upgrades without installing them
weaver skill sync                              # copy the installed @appweaver/skill into the agent directories
```

After the install, `weaver upgrade` runs `weaver skill sync`, which copies the skill of the project's `@appweaver/skill`
dev dependency into `skills/appweaver/` of every agent directory (`.claude`, `.agents`, `.github`, …); run it alone after
installing the package by hand. Besides the `@appweaver/*` packages, `weaver upgrade` bumps the companion packages the project already has (Prisma
and its adapters, TypeBox, TypeScript) to the exact versions the target release is built with. It never adds missing
packages (except `typebox`, when the project still has the `@sinclair/typebox` it replaces) or downgrades newer ones. An
upgrade to a later major version needs no `--force`. The libraries of the drivers (BullMQ, Cron, Handlebars, IoRedis,
Nodemailer, Sharp) come with their `@appweaver/*` driver packages. Run `weaver generate` afterwards when Prisma is upgraded.

## Managing modules

The optional modules of `@appweaver/create` are added to and removed from an existing project with the same templates,
of the version the project's `@appweaver/cli` is at:

```sh
weaver module list                     # the modules, whether enabled, their packages and requirements
weaver module add redis queue docker   # add modules with the modules they require, and install them
weaver module add sms                  # the Twilio SMS sender, logging the messages in dev and test
weaver module add payments             # the payments with the Stripe driver, the fake gateway until its keys are set
weaver module add web --database mysql # add the server and the database (data) it requires, on MySQL
weaver module add release --release-platform gitlab   # semantic-release with the GitLab pipeline (github, none)
weaver module add templates --dry-run  # print the files and configuration it would change
weaver module add docker --force       # overwrite the existing files instead of skipping them
weaver module remove docker            # remove modules (alias: rm), deleting their files
weaver module remove mailer --no-install
weaver module add @acme/appweaver-gcs  # install a module package (no install scripts), print its providers
weaver module new audit-log            # create the local module src/modules/audit-log/
```

A module is enabled when the project depends on its packages (`locales`, `docker`, `kubernetes` and `release` when `locales/`, `Dockerfile`,
`chart/Chart.yaml` and `.releaserc.yml` exist, `timeseries` when `appweaver.json` sets `timeseries.provider`). `add` writes the module's packages into `package.json`, its values into `appweaver.json` (or `appweaver.yml`), its files (skipping
the existing ones that differ), and what it adds to the enabled modules: the database, migrations and seed services and
the Redis service of `docker-compose.yml`, the server port and health check, the Dockerfile `COPY` of the public,
template, translation and Prisma files, the email templates and texts of the mailer, the sections of
`chart/values.yaml` and the templates of the Helm chart. `data` is added on the database of
`--database` (`sqlite` by default), with its password in `.env` and `.env.example`, `release` with the pipeline of
`--release-platform` (`github` by default, see [patterns](./patterns.md#releases)). Adding `locales` restores
the `t` calls of the scaffolded templates that still hold the English texts.

`remove` reverts all of it and deletes the module's files: the whole `templates/` or `locales/` directory, the Docker
files, the mailer's email templates and its unchanged `emails` texts of `locales/en.json`. Removing `locales` first
writes the English texts of `locales/en.json` into the
templates, so they keep rendering (the other languages are lost). A module another enabled module requires cannot be
removed alone (`queue` requires `redis`, `web` requires `data`). Removing `data` deletes the whole `database/`
directory and the generated types. An `appweaver.json` value changed in the project is kept, and the only files of
`src/` and `database/seeders/` touched are the scaffolded ones of `web` (the `User` resource and its admin seeder),
deleted only while unchanged, so remove the code using a removed module yourself.

A name that is not a scaffold module, with a scope, a `-` or a `/`, is a module package: `add` installs it with
`npm install --ignore-scripts` (`bun
add` on Bun) and prints the providers and requirements of its manifest. `new <name>` creates a local module (kebab-case
name) with its `module.ts`, `config.ts` (the camelCase section of the name) and `main.ts`, enabled without config. A
reusable module goes into a package of its own, created with `npm create @appweaver module <package> -- --contract
storage|mailer|sms|none`, i.e. a Postmark mailer or a Vonage SMS sender (see
[modules.md](./modules.md#creating-a-module-package)).

## Run tests

```sh
npm run test                 # weaver test --coverage: the unit tests with coverage
npm run e2e                  # weaver test --e2e: the e2e tests
weaver test test/unit/a.test.ts --watch   # one file, again on every change
```

`weaver test` runs the Jest of the `@appweaver/tooling` dev dependency on Node (the `"preset": "@appweaver/tooling"` of
`jest.config.json`: SWC, compiling the standard decorators like `tsc`, the JUnit report of `reports/`), and `bun test`
on Bun, with the preload of `test/e2e/support/` for `--e2e`. Both run in the `test` environment unless the shell sets
`NODE_ENV`, whatever the `.env` file holds. The lint, the format and the test tools
come with `@appweaver/tooling`: never add ESLint, Prettier, Jest or SWC to the project yourself.

Test files must use the **`.test.ts`** extension. Place unit tests in `test/unit/` and end-to-end tests in `test/e2e/`,
naming each file after its module. Add or update tests whenever a feature is added or existing behaviour changes.

On Node, the application of the e2e tests loads the compiled `dist`, not the sources: `npm run e2e` builds first (its
`pree2e` script, `weaver build`), while `weaver test --e2e` or `jest` run directly test the last build. A project
scaffolded before v3 adds `"pree2e": "weaver build"` to its scripts. Bun runs the sources.

The e2e setup and teardown are wired automatically, but **each e2e test file must register the per-file database reset
itself**, after the hook that stops the application:

```ts
import { resetTestData } from './support/reset';

describe('My e2e test', () => {
  let app: Application;

  beforeAll(async () => {
    // The test environment sets server.listen to false, so app.server.inject() serves the requests
    app = await createApp();
  });

  afterAll(async () => {
    await app.stop();
  });

  afterAll(resetTestData, 10_000);
});
```

The reset drops the whole test database, so the e2e files run one at a time: keep `"maxWorkers": 1` in
`test/e2e/jest.e2e-config.json`. Run in parallel, the reset of one file drops the tables, the migrations table included,
under a file still running or resetting beside it (`P1014 The underlying table for model _prisma_migrations does not
exist` on a database server).

**AI agents and dangerous database actions.** Prisma refuses a database reset by an AI agent when
`DATABASE_AI_DANGEROUS_ACTIONS_ENABLED` is `false`. **Never change it yourself or get past the refusal another way**,
stop and ask the user to run the command.

## Format code

```sh
npm run format          # weaver format: prettier --write "./**/*.ts"
weaver format --check   # check without writing
```

The Prettier config is `"prettier": "@appweaver/tooling/prettier"` of `package.json`.

## Lint code

```sh
npm run lint        # weaver lint: eslint .
weaver lint --fix   # fix what can be fixed
```

`eslint.config.mjs` exports `eslintConfig({ rootDir: import.meta.dirname })` of `@appweaver/tooling/eslint`, the
recommended rules of ESLint 10 and the type checked typescript-eslint; extend the array it returns with the rules of the
project.
