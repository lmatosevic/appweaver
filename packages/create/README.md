<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  Scaffold a new <a href="https://appweaver.co" target="_blank">Appweaver</a> application or module package in one command.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/create" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/create.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/create.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/create" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/create.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/create.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/create` generates a ready-to-run Appweaver project for Node or Bun: the source layout, configuration files
per environment, a seeded admin user, the test setup, the agent skill files for the chosen AI agent, and the optional
modules (Redis, queue, scheduler, mailer, SMS, templates, locales, time series, Docker files). It also creates
[module packages](#module-packages), the drivers and features published to npm.

## Usage

```sh
npm create @appweaver <name> [description] -- [options]
npx @appweaver/create <name> [description] [options]
```

```sh
npm create @appweaver MyApp "My awesome API" -- --database postgresql --add redis queue docker
npx @appweaver/create MyApp "My awesome API" --all --exclude scheduler
npx @appweaver/create Reports "Nightly reports" --add scheduler --exclude web   # a database worker, no server
npx @appweaver/create Calculator "A calculator" --exclude data web              # the core application alone
```

npm passes the options after `--` to the `create-appweaver` binary, `npx` takes them directly.

The command ends with the next steps of the selected modules, i.e. the first migration and the seeders of a project
with a database:

```
MyApp created successfully!

Next steps:
  - Run "npx weaver migration new init" to add to the database: the table of the seeders, the User model with its roles, permissions, API keys and tokens.
  - Run "npm run seed" once the database is migrated, to create the roles and the admin user.
```

| Flag                     | Description                                                                       | Default      |
|--------------------------|-----------------------------------------------------------------------------------|--------------|
| `--add <modules...>`     | Modules to add to the default ones, separated by spaces or commas                 | `data web`   |
| `--all`                  | Add every module                                                                  | false        |
| `--exclude <modules...>` | Modules to leave out of the default ones or of `--all`, by spaces or commas       | none         |
| `-o, --output-dir <dir>` | Output directory (use ./ for current working directory)                           | project name |
| `--database <type>`      | `sqlite`, `postgresql`, `mysql`, `sqlserver`, the database of `data`              | `sqlite`     |
| `--host <host>`          | Hostname or IP address the server of `web` binds to                               | `0.0.0.0`    |
| `--port <port>`          | Port number the server of `web` listens on                                        | `5000`       |
| `--bun`                  | Use Bun as the application runtime                                                | Node         |
| `--agent <agent>`        | `claude`, `codex`, `junie`, `cursor`, `copilot`, `opencode`, `kiro`, `pi`, `none` | `claude`     |
| `--no-install`           | Skip the installation of the dependencies                                         | installs     |
| `-f, --force`            | Create the project in a directory that is not empty, overwriting its files        | refused      |

An existing directory that is not empty (anything but `.git`) is refused without `--force`, for a project and a module
package alike.

The base project depends only on `@appweaver/cli`, `@appweaver/common`, `@appweaver/core` and TypeBox, a minimal
application without a database or a server, and `data` and `web` are added to it by default, making a web API.
`--exclude` leaves out any module, the default ones included and without `--all`: `--exclude web` keeps the database
without a server, `--exclude data web` the core application alone (`web` requires `data`, so excluding `data` alone is
refused). A module installs its packages, and a module required by an added one is added along with it:

| Module           | Adds                                                                                                           | Without it                                  |
|------------------|----------------------------------------------------------------------------------------------------------------|---------------------------------------------|
| `data` (default) | `@appweaver/data`, `@appweaver/sharp`, Prisma, `database/`, the generated types, the test database             | no database                                 |
| `web` (default)  | `@appweaver/web`, requires `data`, the server config, the `User` auth resource, its admin seeder and `public/` | no HTTP server, no auth model               |
| `redis`          | `@appweaver/redis`, the Redis connection, the Redis service of `docker-compose.yml`                            | memory, cache and rate limit in the process |
| `queue`          | `@appweaver/bullmq`, requires `redis`                                                                          | in-memory queue                             |
| `scheduler`      | `@appweaver/cron`                                                                                              | scheduler disabled                          |
| `mailer`         | `@appweaver/nodemailer`, the account email templates with `templates`, their texts with `locales`              | mailer disabled                             |
| `sms`            | `@appweaver/twilio`, the `json` SMS sender in dev and test, the Twilio keys of `.env`                          | SMS 2FA and phone verification disabled     |
| `payments`       | `@appweaver/payments`, `@appweaver/stripe`, requires `data`, the Stripe keys of `.env`, `fake` gateway in test | no online payments                          |
| `blockchain`     | `@appweaver/blockchain`, `@appweaver/ethereum`, the network and wallet keys of `.env`, `mock` network in test  | no blockchain integration                   |
| `templates`      | `@appweaver/handlebars` and `templates/`                                                                       | no template engine                          |
| `locales`        | `locales/en.json`, empty without the mailer                                                                    | English texts written into the templates    |
| `timeseries`     | The time series of the models in the database, requires `data`, TimescaleDB (image included) on PostgreSQL     | time series in the database (`auto`)        |
| `telemetry`      | `@appweaver/opentelemetry`, the OTLP endpoint, telemetry off in the `test` environment                         | no telemetry exported                       |
| `docker`         | `Dockerfile`, `.dockerignore`, `docker-compose.yml`, `start.sh`                                                | no Docker files                             |

The modules of an existing project are managed with the `weaver` CLI, from the same templates:

```sh
npx weaver module list
npx weaver module add templates locales
npx weaver module remove docker
```

With `data`, create the first migration and seed the database:

```sh
cd my-app
npx weaver migration new init
npm run seed
npm run dev
```

## Module packages

```sh
npm create @appweaver module <package> [description] -- [options]
```

```sh
npm create @appweaver module @acme/appweaver-gcs "Google Cloud Storage driver" -- --contract storage
npm create @appweaver module @acme/appweaver-vonage "Vonage SMS sender" -- --contract sms
npx @appweaver/create module @acme/appweaver-audit
```

| Flag                     | Description                                                                | Default                        |
|--------------------------|----------------------------------------------------------------------------|--------------------------------|
| `-o, --output-dir <dir>` | Output directory                                                           | package name without its scope |
| `--contract <contract>`  | The contract its driver implements: `storage`, `mailer`, `sms`, `none`     | `none`                         |
| `-f, --force`            | Create the package in a directory that is not empty, overwriting its files | refused                        |

The package is a module enabled by installing it: its `package.json` has the `appweaver.module` field and the
`appweaver-module` keyword, with `@appweaver/common` and `@appweaver/core` as peer dependencies. It holds the manifest
(`src/module.ts`), a config section (`src/config.ts`), and either a driver class (`GcsStorage`, `PostmarkMailer`,
`VonageSms`) with a test running the contract suite of `@appweaver/testing`, or the startup code of a feature module
(`src/main.ts`), with the TypeScript and Jest setup. The short name, without the scope and the `appweaver-` prefix
(`gcs`), is the name of its provider and of its config section (`storage.gcs`, `sms.vonage`).

```sh
cd appweaver-gcs
npm install
npm test
npm publish
```

An application then adds it with `weaver module add @acme/appweaver-gcs`.

## Documentation

- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview
  of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference
  shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
