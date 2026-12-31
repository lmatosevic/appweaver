# Configuration

Appweaver uses a centralized configuration system based on TypeBox schema validation. Configuration values are loaded
from multiple sources and merged in priority order.

## Configuration loading order

Configuration is loaded and merged in the following order (later sources override earlier ones):

1. **Default values** defined in the TypeBox schema
2. **Global config** `appweaver.json` (properties under the `config` key)
3. **Inline environment config** `appweaver.json` (properties under the `environments.{NODE_ENV}` key)
4. **Environment-specific config** `appweaver.{NODE_ENV}.json` (properties under the `config` key)
5. **Default .env file** `.env`, which never replaces a variable the process environment already has
6. **Process environment** variables
7. **Environment-specific .env file** `.env.{NODE_ENV}` (overrides all above, the process environment included)

The environment names are `test`, `local`, `dev`, `staging`, `qa`, and `prod`. `NODE_ENV=development` resolves to `dev`
and `NODE_ENV=production` to `prod`, for `APP_ENV`, the names of the `environments` sections, and the
environment-specific file names, and an unset `NODE_ENV` resolves to `prod`.

Each config file is JSON or YAML (`appweaver.yml` or `appweaver.yaml`, see
[YAML configuration format](#yaml-configuration-format)), and the order above is the same in any mix of them.

The loaded files are logged at the `debug` level on startup, an inline section as `./appweaver.json#environments.test`.

`.env` values support `${VAR_NAME}` expansion referencing any other environment variable; escape as `\${VAR_NAME}` to
keep it literal. A variable of the process environment is taken as it is, a `$` in it included. A variable referring to
itself expands to nothing, and a reference that never ends (`B=$A/bin` of `A=$A:/x`) fails the start with
`CONFIGURATION_INVALID`.

## JSON configuration format

Configuration in JSON files is nested under the `config` key using camelCase property names. This is the preferred way
for application configuration, committed with the project. These are automatically mapped to their
`SCREAMING_SNAKE_CASE` equivalents:

```json
{
  "config": {
    "app": {
      "name": "MyApp",
      "env": "prod"
    },
    "server": {
      "port": 3000,
      "apiPrefix": "/api"
    },
    "database": {
      "url": "postgresql://${DB_USER}:${DB_PASSWORD}@${DB_HOST:-localhost}:5432/${DB_NAME}"
    }
  }
}
```

Write a key by its camelCase name in the object of its section, as the JSON Schema of `appweaver.json` describes it,
so the editor completes and checks it: `SECURITY_ACCOUNT_VERIFY_EMAIL_ENABLED` is `security.account.verifyEmailEnabled`.
Another nesting of the same name (`"verifyEmail": { "enabled": true }`) loads too, unchecked by the schema.

### Environment configuration

The overrides of each environment go to the `environments` key of `appweaver.json`, keyed by the environment name. The
section matching `NODE_ENV` is merged over `config` property by property (an array value replaces the whole array),
the other ones are ignored. This keeps the whole configuration in a single file, which is what `@appweaver/create`
scaffolds:

```json
{
  "config": {
    "database": {
      "url": "file:./data/app.db"
    }
  },
  "environments": {
    "dev": {
      "log": {
        "level": "debug",
        "pretty": true
      }
    },
    "test": {
      "log": {
        "level": "silent",
        "sync": true
      },
      "database": {
        "url": "file:./temp/test.db"
      }
    }
  }
}
```

An `appweaver.{env}.json` file, holding its overrides under the `config` key, is still loaded over the matching
section. Use it when an environment's config is supplied separately from the project, i.e. mounted into a production
container, or kept out of git. Only `appweaver.json` may declare `environments`; an `appweaver.{env}.json` declaring
them fails the startup with a `CONFIGURATION_INVALID` error.

### YAML configuration format

`appweaver.yml` (or `.yaml`) replaces `appweaver.json`, and `appweaver.{env}.yml` an `appweaver.{env}.json`, with the
same `config` and `environments` keys, so every JSON example of this documentation applies to it. Create a project
with it by `npx @appweaver/create <name> --yaml`; `weaver module add` and `remove` edit it in place, keeping its
comments:

```yaml
# yaml-language-server: $schema=./appweaver.schema.json

config:
  database:
    url: postgresql://${DB_USER:-app}:${DB_PASSWORD}@${DB_HOST:-localhost}:5432/app

environments:
  dev:
    log: { level: debug, pretty: true }
  test:
    log: { level: silent, sync: true }
```

- A file exists in one format only: `appweaver.json` beside `appweaver.yml`, or `appweaver.prod.yml` beside
  `appweaver.prod.yaml`, fails the startup with `CONFIGURATION_INVALID`, for the files of `test`, `local`, `dev`,
  `staging`, `qa` and `prod` in every environment. The global file and the one of an environment may differ in format,
  i.e. `appweaver.yml` with a mounted `appweaver.prod.json`.
- The first comment gives an editor using the YAML language server the JSON Schema, in place of the `$schema` key.
- A string key takes a value as it is written: `sender: +385911234567`, `version: 1.0` and `code: 007` need no
  quotes, although YAML reads them as numbers. A number, duration or size key takes the number (`ratio: 1.0`,
  `timeout: 1e3`), and so does a key no section declares, read with `config.env()`, `config.int()` or `config.arr()`:
  read it with `config.str()` for the written text, or quote it. The YAML is 1.2, so `no`, `on` and a date stay
  strings.
- Anchors, aliases and `<<` merge keys work, i.e. for a section two environments share. A merge key replaces a nested
  section as a whole, unlike `environments` over `config`.
- A Docker image needs the file too: the `Dockerfile` of a project created before the YAML support copies only
  `appweaver*.json`, so change it to `COPY --from=build /usr/app/appweaver.* /usr/app/`.

### Environment variable references

String values (and the strings of array values) of the config files expand references to the environment variables,
which include the variables of the `.env` files. Keep passwords and other secrets in the gitignored `.env`, and
reference them from the committed config files instead of writing them there:

| Syntax                    | Expands to                                                     |
| ------------------------- | -------------------------------------------------------------- |
| `${VAR_NAME}`             | The variable's value, or an empty string when it is not set    |
| `${VAR_NAME:-default}`    | The variable's value, or `default` when it is not set or empty |
| `\\${VAR_NAME}` (in JSON) | The literal `${VAR_NAME}`, as `\${VAR_NAME}` in unquoted YAML  |

Only the braced form is expanded, so a `$` elsewhere in a value stays as it is. A value expanding to an empty string is
skipped like an empty value, so the schema default applies. Use a `:-default` for the values a deployment overrides,
like the `DB_HOST` a docker-compose container sets to the database service name.

## Environment variable parsing

- **Boolean**: `'true'`, `'on'`, `'yes'`, `'1'` (case-insensitive) are parsed as `true`; all others as `false`
- **Array**: a JSON array (`["a,b", "c"]`, for items holding a comma), or a comma-separated list whose items are
  trimmed (`a, b`). An ambiguous value fails the startup with `CONFIGURATION_INVALID` instead of becoming one item: a
  JSON array that does not parse, an empty item (`a,,b`, a trailing comma) or a quoted item (`"a","b"`)
- **Numbers**: Parsed as integers or floats based on schema type
- **Durations** (the `duration` keys): an integer of milliseconds (`5000`), or a number with a unit, `ms`, `s`, `m`,
  `h`, `d` or `w` (`'200ms'`, `'30s'`, `'15m'`, `'7d'`), read as milliseconds in the code (`jwtConfig.EXPIRES_IN` is
  `604800000` for `'7d'`). The TOTP `period` is the only key in seconds, as RFC 6238 defines it
- **Sizes** (the `size` keys): an integer of bytes (`1048576`), or a number with a unit in powers of 1024, `B`, `K`,
  `M`, `G` or `T`, with an optional `B` or `iB` (`'64KB'`, `'5MB'`, `'1G'`), read as bytes in the code
- **Strings**: Used as-is

A value of a duration or a size key that is neither fails the startup with `CONFIGURATION_INVALID` naming the key.
Define such a key of your own with `Duration` and `Size` of `@appweaver/common`:

```ts
export const reportsConfig = defineConfig('reports', {
  TIMEOUT: Duration({ default: '30s', minimum: 1000 }), // number of milliseconds
  MAX_UPLOAD: Size({ default: '5MB' }) // number of bytes
});
```

Unknown environment variables are preserved with an `_appweaver_` prefix.

## Reading the config in code

The config is split into **sections**, each declared with `defineConfig` by the module it belongs to. A section reads
its keys by their short names: the section `server` reads `SERVER_PORT` as `serverConfig.PORT`, and the JSON value
`config.server.port`. The environment variable names and the JSON paths of every key are the same as before, only the
code reads them through their section:

```ts
import { appConfig, logConfig } from '@appweaver/common';
import { databaseConfig } from '@appweaver/data';
import { serverConfig } from '@appweaver/web';

serverConfig.PORT; // number
appConfig.HOSTNAME; // string
databaseConfig.URL; // string
```

| Section variable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Keys                             | Imported from           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ----------------------- |
| `appConfig`, `logConfig`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `APP_*`, `LOG_*`                 | `@appweaver/common`     |
| `cacheConfig`, `eventsConfig`, `healthConfig` (`HEALTH_CHECK_*`: `PORT`, `HOST`, `PICK_INSTANCES`, `OMIT_INSTANCES`), `healthMetricsConfig` (`HEALTH_CHECK_METRICS_*`: `ENABLED`, `SAMPLE_INTERVAL`, `DISK_PATHS`, `STREAM`), `localeConfig`, `mailerConfig`, `memoryConfig`, `queueConfig`, `schedulerConfig`, `securityStoreConfig` (`SECURITY_STORE_*`), `smsConfig`, `storageConfig`, `templateConfig`                                                                                                                                                                                                                                                                                                               | `CACHE_*`, `HEALTH_CHECK_*`, ... | `@appweaver/core`       |
| `databaseConfig`, `resourceConfig`, `exportConfig`, `imageConfig`, `audioConfig`, `videoConfig`, `passwordConfig`, `apiKeyConfig`, `systemConfig`, `auditConfig`, `audit<Category>Config` (`AUDIT_CHANGES_*`, `AUDIT_AUTH_*`, `AUDIT_READ_*`, `AUDIT_WRITE_*`, `AUDIT_CUSTOM_*`, `AUDIT_ROUTES_*`)                                                                                                                                                                                                                                                                                                               | `DATABASE_*`, `RESOURCE_*`, ...  | `@appweaver/data`       |
| `serverConfig`, `rateLimitConfig`, `swaggerConfig`, `corsConfig`, `healthCheckConfig`, `healthMetricsAccessConfig` (`HEALTH_CHECK_METRICS_ROLES`, `HEALTH_CHECK_METRICS_PERMISSIONS`), `templatePreviewConfig`, `securityConfig` (`SECURITY_*` not elsewhere), `accountConfig`, `twoFactorConfig` (`SECURITY_ACCOUNT_TWO_FACTOR_*`), `totpConfig` (`SECURITY_ACCOUNT_TWO_FACTOR_TOTP_*`), `recoveryCodesConfig` (`SECURITY_ACCOUNT_TWO_FACTOR_RECOVERY_CODES_*`), `recaptchaConfig`, `turnstileConfig`, `basicAuthConfig`, `jwtConfig`, `oauth2Config`, `oauth2<Provider>Config` (`SECURITY_OAUTH2_<PROVIDER>_*`, i.e. `oauth2GoogleConfig`), `auditRequestConfig` (`AUDIT_EXCLUDE_PATHS`, `AUDIT_REQUEST_BODY`) | `SERVER_*`, `SECURITY_*`, ...    | `@appweaver/web`        |
| `redisConfig`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `MEMORY_REDIS_*`                 | `@appweaver/redis`      |
| `smtpConfig`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `MAILER_SMTP_*`                  | `@appweaver/nodemailer` |
| `twilioConfig`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `SMS_TWILIO_*`                   | `@appweaver/twilio`     |
| `ffmpegConfig`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `FFMPEG_*`                       | `@appweaver/ffmpeg`     |
| `s3Config`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `STORAGE_S3_*`                   | `@appweaver/s3`         |

A section is parsed on the first access of one of its values, with the defaults of its schema, then kept frozen. A
missing or invalid value throws a `ConfigurationError` (`CONFIGURATION_INVALID`) naming only the invalid keys of the
section, each with its environment variable and JSON path. A key no section declares is ignored. `weaver config check`
finds the invalid values before the startup (see [Inspecting the config](#inspecting-the-config)).

### Application config

An application declares its own settings the same way, typed and validated, instead of reading untyped keys:

```ts
import { Type } from 'typebox';
import { defineConfig } from '@appweaver/common';

export const paymentConfig = defineConfig('payment', {
  API_KEY: Type.String(), // PAYMENT_API_KEY, or config.payment.apiKey of appweaver.json
  TIMEOUT: Type.Integer({ default: 10_000 })
});

paymentConfig.TIMEOUT; // number
```

A section path can be nested (`defineConfig('storage.gcs', ...)` reads `STORAGE_GCS_*` and `config.storage.gcs.*`).
Two sections, even of two packages, can share a path with their own keys (`healthCheck` of `@appweaver/core` and
`@appweaver/web`, `security.oauth2` of `@appweaver/data` and `@appweaver/web`), but a flattened key belongs to one
section only, otherwise the second definition throws a `ConfigurationError`.

### Config helper methods

The `config` object of `@appweaver/common` reads any key by its flattened name, including the keys no section declares,
with typed accessor methods:

```ts
import { config } from '@appweaver/common';

config.env('APP_ENV', 'prod'); // string
config.str('APP_NAME', 'MyApp'); // string
config.int('SERVER_PORT', 5000); // number (integer)
config.float('SOME_RATIO', 0.5); // number (float)
config.bool('CACHE_ENABLED', true); // boolean
config.arr('CORS_METHODS', ['*']); // string[]
```

A key of a section returns its parsed value, any other key its raw value from the environment or the config files.

### Overriding the config in tests

`configOverrides` of `@appweaver/common` replaces the value of any key, by its flattened name, in every section:

```ts
import { configOverrides } from '@appweaver/common';

beforeEach(() => {
  configOverrides.SECURITY_API_KEY_ENABLED = true;
});

afterEach(() => {
  delete configOverrides.SECURITY_API_KEY_ENABLED;
});
```

A module reading the config when it is imported needs the override before its import, set in a `jest.mock` factory of
`@appweaver/common` (`Object.assign(jest.requireActual('@appweaver/common').configOverrides, { ... })`).

## Inspecting the config

`weaver config` (alias `cfg`) creates the application without starting it, so every enabled module and the application
files have defined their sections, then:

```sh
weaver config schema                           # write ./appweaver.schema.json
weaver config schema -o ./schemas/config.json   # another output path
weaver config print                            # every key with its source and value, the secrets hidden
NODE_ENV=prod weaver config check              # validate every section, exit 1 listing the errors
```

- **`schema`** writes the JSON Schema of `appweaver.json` from the sections of the enabled modules: every key under its
  camelCase name in its section, with its type and default, for `config` and each `environments.<env>`.
  The `$schema` of `appweaver.json` points to it, for the completion and validation of the sections of the module
  packages and of the application (an `appweaver.yml` by its `# yaml-language-server: $schema=./appweaver.schema.json`
  comment). `weaver generate` writes the same file from the sections the enabled modules list
  in their `config` (on every run, so after adding a module too), and this command is only needed for a section
  defined in an application file outside a module:

  ```json
  {
    "$schema": "./appweaver.schema.json",
    "config": {}
  }
  ```

- **`print`** lists every flattened key with its source: `override` (`configOverrides`), `env` (the environment and
  the `.env` files), `json` (the `appweaver` config files, the YAML ones too) or `default`. `configSource(key)` of `@appweaver/common`
  returns the same in code. A value is shown as `********` when its key ends with `PASSWORD`, `SECRET`, `TOKEN`,
  `PRIVATE_KEY`, `CREDENTIALS` or `API_KEY`, or its schema has the `secret: true` option:

  ```ts
  export const paymentConfig = defineConfig('payment', {
    /** The signing key of the webhooks. */
    WEBHOOK_KEY: Type.String({ secret: true })
  });
  ```

- **`check`** parses every section and exits with 1, listing each invalid key with its environment variable and JSON
  path. Run it in CI with the environment of the deployment, so a missing secret fails the pipeline, not the startup.

## Providers

Every `*_PROVIDER` key (`config.<section>.provider`) selects the implementation of a contract, and takes:

| Value            | Selects                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `auto` (default) | The driver of an enabled module, otherwise the fallback of core, otherwise none.                                                |
| `none`           | Nothing: the contract is not defined, and neither are the services requiring it (`EmailService` without a `Mailer`).            |
| A provider name  | The provider of that name of any enabled module, i.e. `memory` or `json`. A name no enabled module provides fails the startup.  |
| A module path    | A value with a `.`, `/` or `@` loads the class the file exports, i.e. `@/infra/my-storage` for a driver inside the application. |

| Contract         | Key                       | Providers                         | `auto` selects                                                                                                                |
| ---------------- | ------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `Memory`         | `MEMORY_PROVIDER`         | `memory`, `redis`                 | `redis` with `@appweaver/redis`, otherwise `memory`                                                                           |
| `Cache`          | `CACHE_PROVIDER`          | `memory`                          | `memory`, stored in the selected `Memory` (so in Redis with `redis`)                                                          |
| `Events`         | `EVENTS_PROVIDER`         | `node`                            | `node`                                                                                                                        |
| `PubSub`         | `PUBSUB_PROVIDER`         | `memory`, `redis`                 | `redis` with `@appweaver/redis`, otherwise `memory`                                                                           |
| `Storage`        | `STORAGE_PROVIDER`        | `local`, `s3`                     | `s3` with `@appweaver/s3`, otherwise `local`                                                                                  |
| `SecurityStore`  | `SECURITY_STORE_PROVIDER` | `database`, `memory`              | `database` with the `@appweaver/data` module, otherwise none; `memory` only by its name                                       |
| `SessionStore`   | `SECURITY_SESSION_STORE_PROVIDER` | `memory`, `database`      | `memory` with a shared `Memory` (`redis`), otherwise `database` with `@appweaver/data`, otherwise `memory`                    |
| `Queue`          | `QUEUE_PROVIDER`          | `memory`, `bullmq`                | `bullmq` with `@appweaver/bullmq` (it requires `@appweaver/redis`), otherwise `memory`                                        |
| `Mailer`         | `MAILER_PROVIDER`         | `smtp`, `json`                    | `smtp` with `@appweaver/nodemailer`, otherwise none; `json` only by its name                                                  |
| `SmsSender`      | `SMS_PROVIDER`            | `twilio`, `json`                  | `twilio` with `@appweaver/twilio`, otherwise none; `json` only by its name                                                    |
| `TemplateEngine` | `TEMPLATE_PROVIDER`       | `handlebars`                      | `handlebars` with `@appweaver/handlebars`, otherwise none                                                                     |
| `Scheduler`      | `SCHEDULER_PROVIDER`      | `cron`                            | `cron` with `@appweaver/cron`, otherwise none                                                                                 |
| `Database`       | `DATABASE_PROVIDER`       | `prisma`                          | `prisma` with `@appweaver/data`                                                                                               |
| `ImageProcessor` | `IMAGE_PROVIDER`          | `sharp`                           | `sharp` with `@appweaver/sharp`, otherwise none (images stored as uploaded)                                                   |
| `AudioProcessor` | `AUDIO_PROVIDER`          | `ffmpeg`                          | `ffmpeg` with `@appweaver/ffmpeg`, otherwise none (audio stored as uploaded)                                                  |
| `VideoProcessor` | `VIDEO_PROVIDER`          | `ffmpeg`                          | `ffmpeg` with `@appweaver/ffmpeg`, otherwise none (videos stored as uploaded)                                                 |
| `TimeSeries`     | `TIMESERIES_PROVIDER`     | `database`, `timescale`, `memory` | `database` with `@appweaver/data`, unless a module of another driver is enabled; `timescale` and `memory` only by their names |

- Each driver is the module of its package (see [modules](./modules.md)), enabled by installing the package, so
  `npm install @appweaver/redis` moves the memory, the cache and the rate limit to Redis without any config.
- Two enabled drivers of one contract fail an `auto` key with `MODULE_PROVIDER_AMBIGUOUS` until one is selected by
  name. An unknown name fails with `MODULE_PROVIDER_MISSING`.
- `selectedProvider(Contract)` of `@appweaver/core` returns the name of the selected provider (or the module path),
  `undefined` when none is. The selection is logged at the `debug` level on startup.
- A production application falling back to the `memory` queue logs a warning, since its jobs (and the queued emails)
  are lost on a restart.
- A test environment selects the in-process drivers by name while the driver packages stay installed:

```json
{
  "environments": {
    "test": {
      "memory": {
        "provider": "memory"
      },
      "queue": {
        "provider": "memory"
      },
      "mailer": {
        "provider": "json"
      },
      "scheduler": {
        "autoStartJob": false
      }
    }
  }
}
```

---

## Configuration properties

### Application (APP\_\*)

| Property                 | Type     | Default                            | Description                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------ | -------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ENV`                | enum     | `'prod'`                           | Application environment. Values: `test`, `local`, `dev`, `staging`, `qa`, `prod`. Mapped from `NODE_ENV`.                                                                                                                                                                                                                                                                                   |
| `APP_NAME`               | string   | `'Appweaver'`                      | Application name.                                                                                                                                                                                                                                                                                                                                                                           |
| `APP_DESCRIPTION`        | string?  | -                                  | Application description.                                                                                                                                                                                                                                                                                                                                                                    |
| `APP_HOSTNAME`           | string   | `'http://localhost:{SERVER_PORT}'` | Application hostname URL.                                                                                                                                                                                                                                                                                                                                                                   |
| `APP_TYPE_BASE`          | string   | `'urn:appweaver'`                  | Base of the type URIs of the application, i.e. `urn:appweaver:error:resource-not-found`. A URL base is joined with slashes.                                                                                                                                                                                                                                                                 |
| `APP_SHUTDOWN_TIMEOUT`   | duration | `'10s'`                            | How long the application may take to stop, `0` for no limit. What still runs then is left behind and the process exits with a failure. The last fifth of it (2 seconds at most) is kept to close the drivers. Keep it within the time the platform waits before it kills the process (10 seconds on Docker, 30 on Kubernetes).                                                              |
| `APP_SHUTDOWN_DELAY`     | duration | `0`                                | How long the application keeps serving after a termination signal (`SIGTERM`, `SIGINT`), its readiness answering 503 already: the time the load balancer needs to stop sending it requests, i.e. `5s` on Kubernetes, where a pod is taken out of its service while it already stops. A second signal ends the wait. It comes before `APP_SHUTDOWN_TIMEOUT`, so the platform waits for both. |
| `APP_RUNTIME`            | enum     | `'node'`                           | Application runtime. Autodetects Bun global module. Values: `node`, `bun`                                                                                                                                                                                                                                                                                                                   |
| `APP_VERSION`            | string   | `'unknown'`                        | Application version. Mapped from `npm_package_version`.                                                                                                                                                                                                                                                                                                                                     |
| `APP_BUILD_PATH`         | string   | `'./dist'`                         | Path to compiled build artifacts.                                                                                                                                                                                                                                                                                                                                                           |
| `APP_SOURCE_PATH`        | string   | `'./src'`                          | Path to the application source code. Used in other path variables with <srcPath> placeholder.                                                                                                                                                                                                                                                                                               |
| `APP_SCAN_FILES_PATTERN` | string   | `'<srcPath>/*/index.ts'`           | Glob pattern for scanning application files.                                                                                                                                                                                                                                                                                                                                                |
| `APP_MAIN_FILE_PATH`     | string   | `'<srcPath>/main.ts'`              | Path to main application entrypoint file.                                                                                                                                                                                                                                                                                                                                                   |
| `APP_TASKS_DIR_PATH`     | string   | `'<srcPath>/tasks'`                | Directory of the tasks `weaver run` lists and runs by name. See [cli](./cli.md#weaver-run).                                                                                                                                                                                                                                                                                                 |
| `APP_MODULES_PATTERN`    | string   | `'<srcPath>/modules/*/module.ts'`  | Glob of the manifests of the local modules, empty to find none. See [modules](./modules.md).                                                                                                                                                                                                                                                                                                |
| `APP_MODULES`            | string[] | `[]`                               | Paths of the module manifests to enable besides the package and local ones, relative to the project root.                                                                                                                                                                                                                                                                                   |
| `APP_MODULES_DISABLED`   | string[] | `[]`                               | Names of the modules to leave disabled, i.e. `@appweaver/web` for an application without a server.                                                                                                                                                                                                                                                                                          |

### Logging (LOG\_\*)

| Property               | Type     | Default    | Description                                                                                     |
| ---------------------- | -------- | ---------- | ----------------------------------------------------------------------------------------------- |
| `LOG_LEVEL`            | enum     | `'info'`   | Minimum log level. Values: `silent`, `trace`, `debug`, `info`, `warn`, `error`, `fatal`.        |
| `LOG_LEVELS`           | record   | `{}`       | Level of each named logger, overriding `LOG_LEVEL`, i.e. `LOG_LEVELS=database:debug`.           |
| `LOG_PATH`             | string?  | -          | Path to log file. If unset, logs to console only.                                               |
| `LOG_STREAM`           | enum     | `'stdout'` | Stream of the console logs, `stdout` or `stderr` (`weaver run` writes a task's logs to stderr). |
| `LOG_ROTATE`           | boolean  | `true`     | Enable log file rotation.                                                                       |
| `LOG_ROTATE_SIZE`      | size     | `'100MB'`  | Maximum size per log file before rotation, bytes or a size string.                              |
| `LOG_ROTATE_MAX_SIZE`  | size     | `'5GB'`    | Maximum total size of all log files, bytes or a size string.                                    |
| `LOG_ROTATE_MAX_FILES` | integer  | `1000`     | Maximum number of rotated log files to keep.                                                    |
| `LOG_ROTATE_INTERVAL`  | duration | `'1d'`     | Rotation interval, milliseconds or a duration string of whole seconds (`'1d'` for daily).       |
| `LOG_ROTATE_COMPRESS`  | boolean  | `true`     | Compress rotated log files with gzip.                                                           |
| `LOG_PRETTY`           | boolean  | `false`    | Enable pretty-printed JSON logs.                                                                |
| `LOG_SYNC`             | boolean  | `false`    | Write each record before the next statement runs, instead of buffering it.                      |

See [logging](./logging.md) for the loggers and the levels per module.

### Server (SERVER\_\*)

| Property                                | Type     | Default      | Description                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------- | -------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SERVER_PORT`                           | integer  | `5000`       | HTTP server listening port.                                                                                                                                                                                                                                                                                                                                                                                       |
| `SERVER_HOST`                           | string   | `'0.0.0.0'`  | HTTP server listening host/IP.                                                                                                                                                                                                                                                                                                                                                                                    |
| `SERVER_LISTEN`                         | boolean  | `true`       | Listen when the app starts, `false` serves only `app.server.inject()` (e2e tests).                                                                                                                                                                                                                                                                                                                                |
| `SERVER_API_PREFIX`                     | string   | `'/api'`     | Base path prefix for all API routes.                                                                                                                                                                                                                                                                                                                                                                              |
| `SERVER_BODY_MAX_SIZE`                  | size     | `'100MB'`    | Maximum request body size, i.e. of a multipart file upload, bytes or a size string.                                                                                                                                                                                                                                                                                                                               |
| `SERVER_JSON_BODY_MAX_SIZE`             | size     | `'1MB'`      | Maximum size of a JSON request body, parsed at once on the event loop, bytes or a size string.                                                                                                                                                                                                                                                                                                                    |
| `SERVER_STATIC_ENABLED`                 | boolean  | `true`       | Enable serving static files from disk.                                                                                                                                                                                                                                                                                                                                                                            |
| `SERVER_STATIC_DIR_PATH`                | string   | `'./public'` | Directory containing static files.                                                                                                                                                                                                                                                                                                                                                                                |
| `SERVER_STATIC_ROUTE_PREFIX`            | string   | `'/public'`  | URL prefix for static file routes.                                                                                                                                                                                                                                                                                                                                                                                |
| `SERVER_STATIC_RESPONSE_HEADERS`        | string[] | `[]`         | HTTP headers for static files. Format: "{header}: {value}"                                                                                                                                                                                                                                                                                                                                                        |
| `SERVER_STATIC_MAX_AGE`                 | duration | `'30d'`      | Cache-Control max-age for static files, milliseconds or a duration string.                                                                                                                                                                                                                                                                                                                                        |
| `SERVER_STATIC_ALLOWED_HOST`            | string?  | -            | Host allowed to access static files (CORS).                                                                                                                                                                                                                                                                                                                                                                       |
| `SERVER_REQUEST_TIMEOUT`                | duration | `60000`      | Time a request may take to respond before `503 REQUEST_TIMEOUT`, milliseconds or a duration string, `0` for none.                                                                                                                                                                                                                                                                                                 |
| `SERVER_TRANSFER_TIMEOUT`               | duration | `3600000`    | The timeout of the file downloads, uploads, exports and static files, milliseconds or a duration string, `0` for none.                                                                                                                                                                                                                                                                                            |
| `SERVER_TRUST_PROXY`                    | enum     | `false`      | The proxies whose `X-Forwarded-*` headers are trusted, giving `request.ip`: `false` (none, the connection's address), a comma-separated list of proxy IPs, CIDR ranges, `loopback`, `linklocal`, `uniquelocal` (`10.0.0.0/8`), a number of hops (`1`, only when the server is reachable through its proxies alone), or `true` (every hop: the client chooses its IP unless the proxy replaces `X-Forwarded-For`). |
| `SERVER_REQUEST_LOGGING_ENABLED`        | boolean  | `false`      | Enable HTTP request/response logging.                                                                                                                                                                                                                                                                                                                                                                             |
| `SERVER_ERROR_DATABASE_MESSAGE_ENABLED` | boolean  | `false`      | Append the message of the database to the detail of a database error response, in every environment.                                                                                                                                                                                                                                                                                                              |
| `SERVER_ERROR_RESPONSE_MAX_COUNT`       | integer  | `20`         | Maximum validation errors per response. Above `1` every failure is reported, else only the first.                                                                                                                                                                                                                                                                                                                 |

A route sets its own timeout with its `timeout` option (`createRoutes({ query: { timeout: 5000 } })`,
`registerRoute(handler, { timeout: 0 })`). The timeout answers the client and aborts `request.signal`, but the work of
the request runs on: Prisma takes no signal, and a SQLite query blocks the event loop until it ends (see
[database.md](database.md#sqlite-in-production)).

### Response compression (SERVER_COMPRESSION\_\*)

| Property                                  | Type    | Default            | Description                                                                                                              |
| ----------------------------------------- | ------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `SERVER_COMPRESSION_ENABLED`              | boolean | `true`             | Compress the responses, `false` when a reverse proxy or a CDN compresses them already.                                   |
| `SERVER_COMPRESSION_THRESHOLD`            | size    | `'1KB'`            | The size from which a response is compressed, bytes or a size string.                                                    |
| `SERVER_COMPRESSION_ENCODINGS`            | enum[]  | `['zstd', 'gzip']` | The encodings in the server's order of preference (`zstd`, `br`, `gzip`, `deflate`).                                     |
| `SERVER_COMPRESSION_LEVELS`               | record  | `{}`               | The level of each encoding over `{ zstd: 3, br: 4, gzip: 6 }` (`gzip` also for `deflate`).                               |
| `SERVER_COMPRESSION_SYNC_THRESHOLD`       | size?   | by the CPUs        | The size up to which a response is compressed on the event loop, larger ones in the thread pool, bytes or a size string. |
| `SERVER_COMPRESSION_RESPECT_NO_TRANSFORM` | boolean | `true`             | Send a response with `Cache-Control: no-transform` as it is.                                                             |

A route overrides it with its `compress` option: `false`, or `{ threshold, encodings, levels }` over the config
(`createRoutes({ defaults: { compress: { threshold: '4KB' } }, find: { compress: false } })`,
`registerRoute(handler, { compress: false })`). The authentication routes (`security.routePrefix`,
`security.account.routePrefix`), the API key routes (`/api-keys`, the creation answering the plain key), the MCP OAuth
routes and the realtime routes are never compressed unless they set it: a token compressed beside reflected input is
exposed to the BREACH attack, and a stream is written as it goes. A route of the application answering a secret sets
`compress: false`. The
request bodies are never decompressed. A cached response (the `cache` route option) is stored compressed in the
encoding of the request caching it, beside the uncompressed payload, so a hit in that encoding is not compressed again.

### Rate limiting (RATE*LIMIT*\*)

| Property                          | Type      | Default  | Description                                                                                                                             |
| --------------------------------- | --------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `RATE_LIMIT_ENABLED`              | boolean   | `true`   | Enable global rate limiting middleware.                                                                                                 |
| `RATE_LIMIT_MAX`                  | integer   | `1000`   | Maximum requests allowed per time window.                                                                                               |
| `RATE_LIMIT_WINDOW`               | duration  | `60000`  | Rate limit window, milliseconds or a duration string.                                                                                   |
| `RATE_LIMIT_ALLOW_LIST`           | string[]? | -        | IP addresses/patterns exempt from rate limiting.                                                                                        |
| `RATE_LIMIT_STORE`                | enum      | `'auto'` | Store of the counters. `auto`: the Redis connection of the `Memory` provider with `redis`, otherwise the process. `local`: the process. |
| `RATE_LIMIT_SKIP_ON_ERROR`        | boolean   | `true`   | Skip rate limiting instead of failing requests with `503 MEMORY_UNAVAILABLE` when the store errors, e.g. while Redis is down.           |
| `RATE_LIMIT_SECURE_SKIP_ON_ERROR` | boolean   | `false`  | The same for the secure routes (`rateLimit.secure`).                                                                                    |

The limit counts a request before its authentication, so the refused ones (`401`, `403`) count too, unless the
`rateLimit` of the route has a function, which may read the user.

A route marked `rateLimit: { secure: true }` fails closed while the store is unavailable, the others skip the limit.
The login, password change, email verification and reset emails, and 2FA code routes are secure; mark the routes
calling an expensive service (SMS, LLM, payments) the same way. A route's `rateLimit.skipOnError` overrides both keys.

### Swagger / OpenAPI (SWAGGER\_\*)

| Property                | Type    | Default      | Description                                 |
| ----------------------- | ------- | ------------ | ------------------------------------------- |
| `SWAGGER_ENABLED`       | boolean | `true`       | Enable Swagger/OpenAPI documentation UI.    |
| `SWAGGER_PATH`          | string  | `'/swagger'` | URL path for the Swagger UI.                |
| `SWAGGER_HIDE_UNTAGGED` | boolean | `false`      | Hide untagged endpoints from documentation. |

### Health check (HEALTH*CHECK*\*)

The route keys are the `healthCheck` section of `@appweaver/web` (`healthCheckConfig`), the instance filters and the
health listener the `healthCheck` section of `@appweaver/core` (`healthConfig`). The filters are read by
`HealthService` for the route and the health listener alike.

`GET <prefix>/live` needs no authentication and answers `{ "live": true }` as long as the process serves requests,
whatever the state of its services, from the moment the server listens until it closes: the liveness probe of an
orchestrator, which restarts an instance that no longer answers and must not restart one whose database is down. It
and the readiness are never rate limited.

`GET <prefix>/ready` needs no authentication and answers `{ "ready": true }` only once the `onReady` hook of every
service completed (the server listens while the queue workers and the scheduled jobs still start), and from the start
of the shutdown on `{ "ready": false }` with 503 again, while the requests in flight complete. The application sets it
with `HealthService.setReady`, so `checkReadiness()` reports the same state in code.

| Property                      | Type      | Default     | Description                                                                                                                |
| ----------------------------- | --------- | ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| `HEALTH_CHECK_ENABLED`        | boolean   | `true`      | Enable the health check endpoint.                                                                                          |
| `HEALTH_CHECK_AUTH`           | boolean   | `true`      | Require authentication for the health check and the metrics.                                                               |
| `HEALTH_CHECK_ROLES`          | string[]? | -           | Roles allowed to read the health check, one of them being enough, which also requires authentication. Any user by default. |
| `HEALTH_CHECK_PERMISSIONS`    | string[]? | -           | Permissions allowed to read the health check, one of them being enough, which also requires authentication.                |
| `HEALTH_CHECK_ROUTE_PREFIX`   | string    | `'/health'` | URL prefix for health check routes.                                                                                        |
| `HEALTH_CHECK_CACHE_TTL`      | duration  | `3000`      | Cache TTL for the health check response, milliseconds or a duration string.                                                |
| `HEALTH_CHECK_PICK_INSTANCES` | string[]? | -           | List of health check instance names to include in response.                                                                |
| `HEALTH_CHECK_OMIT_INSTANCES` | string[]? | -           | List of health check instance names to exclude from response.                                                              |

`GET <prefix>/check` is read by any authenticated user (`HEALTH_CHECK_AUTH`), or by anyone with `HEALTH_CHECK_AUTH=false`.
`HEALTH_CHECK_ROLES` and `HEALTH_CHECK_PERMISSIONS` narrow it to the users having one of the roles and one of the
permissions (`403 AUTH_FORBIDDEN` for the others), and require authentication even with `HEALTH_CHECK_AUTH=false`.

An application without a database (`DATABASE_PROVIDER=none`) has no users to authenticate, so it sets
`HEALTH_CHECK_AUTH=false` and no roles or permissions for the health check and the metrics, or
`HEALTH_CHECK_ENABLED=false`: otherwise its start fails with a `CONFIGURATION_INVALID` error naming these keys, rather
than serving the health routes to anyone.

### System metrics (HEALTH*CHECK_METRICS*\*)

With `HEALTH_CHECK_METRICS_ENABLED` the instance samples its system metrics every `HEALTH_CHECK_METRICS_SAMPLE_INTERVAL`
(`SystemMetricsService` of `@appweaver/core`): the CPU and the memory of the process and of its host, the event loop,
the disks, and a section per metrics source of the modules (`storage`, `files`, `realtime`) and of the application.
`GET <prefix>/metrics` answers with the latest sample, and with `@appweaver/realtime` the `health.metrics` stream
pushes every sample over the WebSocket or SSE. The sampling keys are the `healthCheck.metrics` section of
`@appweaver/core` (`healthMetricsConfig`), the access keys the one of `@appweaver/web` (`healthMetricsAccessConfig`).

The metrics are read by the users of the health check, unless `HEALTH_CHECK_METRICS_ROLES` or
`HEALTH_CHECK_METRICS_PERMISSIONS` name others, i.e. a health check open to the load balancer and metrics for the
admins only: `HEALTH_CHECK_AUTH=false` with `HEALTH_CHECK_METRICS_ROLES=Admin`. See
[Health and system metrics](./modules.md#health-and-system-metrics).

| Property                               | Type      | Default                    | Description                                                                                                   |
| -------------------------------------- | --------- | -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `HEALTH_CHECK_METRICS_ENABLED`         | boolean   | `false`                    | Sample the system metrics, served by `<prefix>/metrics`, the health listener and the `health.metrics` stream. |
| `HEALTH_CHECK_METRICS_SAMPLE_INTERVAL` | duration  | `1000`                     | Time between two samples, milliseconds or a duration string, 100 ms at least.                                 |
| `HEALTH_CHECK_METRICS_DISK_PATHS`      | string[]  | `['.']`                    | Paths whose filesystems are reported as the disks, read every 10 seconds.                                     |
| `HEALTH_CHECK_METRICS_STREAM`          | boolean   | `true`                     | Stream the samples to the realtime clients, with `@appweaver/realtime`.                                       |
| `HEALTH_CHECK_METRICS_ROLES`           | string[]? | `HEALTH_CHECK_ROLES`       | Roles allowed to read the system metrics, one of them being enough, which also requires authentication.       |
| `HEALTH_CHECK_METRICS_PERMISSIONS`     | string[]? | `HEALTH_CHECK_PERMISSIONS` | Permissions allowed to read the system metrics, one of them being enough, which also requires authentication. |

### Health listener (HEALTH_CHECK_PORT, HEALTH_CHECK_HOST)

An application without the `@appweaver/web` server (a worker, a scheduled job runner) answers `GET /health/check`,
`GET /health/live` and `GET /health/ready` on its own `node:http` listener, without authentication, running the same checks as the health
route: `/health/check` responds with 503 when a check is down, `/health/ready` with 503 while the application is not
ready. With `HEALTH_CHECK_METRICS_ENABLED` it also answers `GET /health/metrics` with the system metrics, without
authentication either, so the port is one only the orchestrator and the monitoring reach. The listener stays off
beside the server of `@appweaver/web`, which answers the health routes itself, and in `weaver run`, whose task may run
beside an application listening on the port.

| Property            | Type    | Default     | Description                                |
| ------------------- | ------- | ----------- | ------------------------------------------ |
| `HEALTH_CHECK_PORT` | integer | `0`         | Port of the health listener, `0` for none. |
| `HEALTH_CHECK_HOST` | string  | `'0.0.0.0'` | Host of the health listener.               |

### CORS (CORS\_\*)

| Property               | Type     | Default | Description                                                                                            |
| ---------------------- | -------- | ------- | ------------------------------------------------------------------------------------------------------ |
| `CORS_ORIGIN`          | string[] | `['*']` | Allowed origins for CORS requests.                                                                     |
| `CORS_METHODS`         | string[] | `['*']` | Allowed HTTP methods.                                                                                  |
| `CORS_ALLOWED_HEADERS` | string[] | `['*']` | Allowed request headers. `traceparent`, `tracestate`, `baggage` and `x-request-id` are always allowed. |
| `CORS_EXPOSED_HEADERS` | string[] | `['*']` | Headers exposed to the browser. `traceresponse` and `x-request-id` are always exposed.                 |
| `CORS_MAX_AGE`         | duration | `'1d'`  | Preflight response cache duration, milliseconds or a duration string of whole seconds.                 |
| `CORS_CREDENTIALS`     | boolean  | `true`  | Allow credentials (cookies, auth headers).                                                             |

### Resources (RESOURCE\_\*)

| Property                            | Type     | Default                               | Description                                                                                                                         |
| ----------------------------------- | -------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `RESOURCE_MODEL_PATTERN`            | string   | `'<srcPath>/resources/*/*model.ts'`   | Glob pattern for resource model files.                                                                                              |
| `RESOURCE_SERVICE_PATTERN`          | string   | `'<srcPath>/resources/*/*service.ts'` | Glob pattern for resource service files.                                                                                            |
| `RESOURCE_POLICY_PATTERN`           | string   | `'<srcPath>/resources/*/*policy.ts'`  | Glob pattern for resource policy files.                                                                                             |
| `RESOURCE_ROUTES_PATTERN`           | string   | `'<srcPath>/resources/*/*routes.ts'`  | Glob pattern for resource routes files.                                                                                             |
| `RESOURCE_GENERATED_TYPES_PATH`     | string   | `'<srcPath>/types/generated.ts'`      | Output path for generated TypeScript types.                                                                                         |
| `RESOURCE_QUERY_METHOD`             | enum     | `'post'`                              | Methods of the `query` routes: `post`, `get`, or `get-post`. Overridable per route.                                                 |
| `RESOURCE_AGGREGATE_METHOD`         | enum     | `'post'`                              | Methods of the `aggregate` routes: `post`, `get`, or `get-post`. Overridable per route.                                             |
| `RESOURCE_BULK_MAX_ITEMS`           | integer  | `2000`                                | Maximum items of a bulk request. Overridable per route (`maxItems`).                                                                |
| `RESOURCE_BULK_TRANSACTION_TIMEOUT` | duration | `5000`                                | Timeout of the transaction a bulk request runs in, milliseconds or a duration string.                                               |
| `RESOURCE_BULK_RETURN_RECORDS`      | boolean  | `true`                                | Respond with the records, or only `{ success, count }`. Overridable per route.                                                      |
| `RESOURCE_FILTER_MAX_CONDITIONS`    | integer  | `100`                                 | Maximum conditions (field and operator keys) of a filter, nested filters included.                                                  |
| `RESOURCE_FILTER_MAX_DEPTH`         | integer  | `5`                                   | Maximum nesting depth of a filter, every nested object or list counting as a level, a geometry of a spatial operator 6 levels more. |
| `RESOURCE_FILTER_MAX_LIST_VALUES`   | integer  | `1000`                                | Maximum number of values of a list in a filter, i.e. of an `_in` list, up to `SPATIAL_MAX_VERTICES` in a geometry.                  |
| `RESOURCE_COUNT_LIMIT`              | integer  | `10000`                               | Records the `totalCount` of a query counts, `totalCountExact: false` beyond them.                                                   |
| `RESOURCE_MAX_OFFSET`               | integer  | `10000`                               | Records an offset page skips, `400 RESOURCE_OFFSET_TOO_LARGE` beyond (use the cursors).                                             |
| `RESOURCE_TEXT_SEARCH_MAX_MATCHES`  | integer  | `1000`                                | Records the full-text search of a query matches (`textSearch: { mode: 'fts' }`), the most relevant.                                 |
| `RESOURCE_AGGREGATE_MAX_PERIODS`    | integer  | `1000`                                | Periods an aggregate splits its range into by its `interval` (10,000 at most), `400 RESOURCE_INVALID_AGGREGATE` beyond.             |

### Data export (EXPORT\_\*)

| Property                       | Type    | Default | Description                                                                                                                                   |
| ------------------------------ | ------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `EXPORT_BATCH_SIZE`            | integer | `1000`  | Number of records per batch during export.                                                                                                    |
| `EXPORT_CSV_DELIMITER`         | string  | `';'`   | CSV field delimiter character.                                                                                                                |
| `EXPORT_CSV_JOIN_DELIMITER`    | string  | `','`   | Delimiter for joining array values in CSV cells.                                                                                              |
| `EXPORT_CSV_ADD_HEADERS`       | boolean | `true`  | Include a header row in CSV exports.                                                                                                          |
| `EXPORT_CSV_ADD_SEPARATOR_ROW` | boolean | `false` | Add separator row (BOM) for Excel compatibility.                                                                                              |
| `EXPORT_CSV_ESCAPE_FORMULAS`   | boolean | `true`  | Prefix with `'` the text cells a spreadsheet would run as a formula (`=`, `+`, `-`, `@`, tab, carriage return), signed numeric text excepted. |

### Security (SECURITY\_\*)

#### General

| Property                          | Type      | Default                | Description                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------- | --------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SECURITY_ROUTE_PREFIX`           | string    | `'/auth'`              | Base path for authentication routes.                                                                                                                                                                                                                                                                                                                                                               |
| `SECURITY_CACHE_TTL`              | duration  | `300000`               | Security cache TTL, milliseconds or a duration string.                                                                                                                                                                                                                                                                                                                                             |
| `SECURITY_EXCHANGE_TOKEN_TTL`     | duration  | `120000`               | One-time token TTL for authentication, milliseconds or a duration string.                                                                                                                                                                                                                                                                                                                          |
| `SECURITY_ALLOWED_REDIRECT_HOSTS` | string[]? | host of `APP_HOSTNAME` | The hosts the redirects of the authentication and account routes may lead to, `*` for any.                                                                                                                                                                                                                                                                                                         |
| `SECURITY_STORE_PROVIDER`         | string    | `'auto'`               | `auto` (`database` with a database), `database`, `memory`, `none`, or a module path.                                                                                                                                                                                                                                                                                                               |
| `SECURITY_SESSION_STORE_PROVIDER` | string    | `'auto'`               | Store of the refresh token sessions: `auto` (`memory` with a `Memory` the instances share, i.e. `redis`, otherwise `database` with a database, otherwise `memory`), `memory`, `database`, `none` (the refresh tokens are not tracked: keep `SECURITY_JWT_EXPIRES_IN` and `SECURITY_JWT_REFRESH_EXPIRES_IN` around `5m`, see [without sessions](./security.md#without-sessions)), or a module path. |

#### Password policy

| Property                       | Type    | Default | Description                                                                                       |
| ------------------------------ | ------- | ------- | ------------------------------------------------------------------------------------------------- |
| `SECURITY_PASSWORD_ENABLED`    | boolean | `true`  | Enable password-based authentication.                                                             |
| `SECURITY_PASSWORD_MIN_LENGTH` | integer | `8`     | Minimum password length, 15 recommended when the password is the only factor (NIST SP 800-63B-4). |
| `SECURITY_PASSWORD_MAX_LENGTH` | integer | `100`   | Maximum password length.                                                                          |
| `SECURITY_PASSWORD_UPPERCASE`  | boolean | `true`  | Require at least one uppercase letter.                                                            |
| `SECURITY_PASSWORD_LOWERCASE`  | boolean | `true`  | Require at least one lowercase letter.                                                            |
| `SECURITY_PASSWORD_NUMERIC`    | boolean | `true`  | Require at least one digit.                                                                       |
| `SECURITY_PASSWORD_SPECIAL`    | boolean | `true`  | Require at least one special character.                                                           |

#### Authentication pages

The hosted pages of [security.md](security.md#authentication-pages): the sign-in, the 2FA code and the password reset.

| Property                                 | Type     | Default                                                                | Description                                                                                                    |
| ---------------------------------------- | -------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `SECURITY_PAGES_ENABLED`                 | boolean  | `false`                                                                | Serve the pages signing the users in (`/auth/sign-in`), resetting a password and showing a verified email.     |
| `SECURITY_PAGES_PROVIDERS`               | string[] | `[]`                                                                   | The OAuth2 providers offered on the sign-in page (`google`, ...), every enabled one by default.                |
| `SECURITY_PAGES_PASSWORD_ENABLED`        | boolean  | `true`                                                                 | Offer the email and password form on the sign-in page, counted with the logins of the API.                     |
| `SECURITY_PAGES_CONTENT_SECURITY_POLICY` | string?  | styles, images and fonts of the application, scripts of the bot checks | The `Content-Security-Policy` header of the pages, `{nonce}` replaced with the nonce of the bot check scripts. |

#### Account management

| Property                                                   | Type      | Default                    | Description                                                                                                   |
| ---------------------------------------------------------- | --------- | -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `SECURITY_ACCOUNT_ROUTE_PREFIX`                            | string    | `'/auth/account'`          | Base path for account management routes.                                                                      |
| `SECURITY_ACCOUNT_VERIFY_EMAIL_ENABLED`                    | boolean   | `true`                     | Enable email verification flow, its routes registered only with a mailer.                                     |
| `SECURITY_ACCOUNT_VERIFY_EMAIL_TOKEN_TTL`                  | duration  | `7200000`                  | Email verification token TTL, milliseconds or a duration string.                                              |
| `SECURITY_ACCOUNT_RESET_PASSWORD_ENABLED`                  | boolean   | `true`                     | Enable password reset flow, its routes registered only with a mailer.                                         |
| `SECURITY_ACCOUNT_RESET_PASSWORD_TOKEN_TTL`                | duration  | `1800000`                  | Password reset token TTL, milliseconds or a duration string.                                                  |
| `SECURITY_ACCOUNT_VERIFY_PHONE_ENABLED`                    | boolean   | `true`                     | Enable phone verification by an SMS code, its routes registered only with an SMS sender.                      |
| `SECURITY_ACCOUNT_VERIFY_PHONE_CODE_TTL`                   | duration  | `600000`                   | Phone verification code TTL, milliseconds or a duration string.                                               |
| `SECURITY_ACCOUNT_TWO_FACTOR_ENABLED`                      | boolean   | `false`                    | Enable two-factor authentication, its routes and its models.                                                  |
| `SECURITY_ACCOUNT_TWO_FACTOR_FORCED`                       | boolean   | `false`                    | Force 2FA for every user (or the forced roles), enrolling the ones without a method.                          |
| `SECURITY_ACCOUNT_TWO_FACTOR_FORCED_ROLES`                 | string[]  | `[]`                       | The roles 2FA is forced for, empty for every user.                                                            |
| `SECURITY_ACCOUNT_TWO_FACTOR_GRACE_PERIOD`                 | duration? | -                          | How long a forced user without a method still signs in fully (`enrollBy`), milliseconds or a duration string. |
| `SECURITY_ACCOUNT_TWO_FACTOR_FORCED_SINCE`                 | string?   | -                          | When 2FA was forced (ISO date), the start of the grace period of the existing users.                          |
| `SECURITY_ACCOUNT_TWO_FACTOR_RESET_ROLES`                  | string[]  | `['Admin']`                | The roles allowed to reset the 2FA of a user (`DELETE /two-factor/users/:id`).                                |
| `SECURITY_ACCOUNT_TWO_FACTOR_CHALLENGE_TTL`                | duration  | `300000`                   | 2FA challenge TTL, milliseconds or a duration string.                                                         |
| `SECURITY_ACCOUNT_TWO_FACTOR_METHODS`                      | enum[]    | `['Email', 'Sms', 'Totp']` | The methods users may enable, each available only with its service (see below).                               |
| `SECURITY_ACCOUNT_TWO_FACTOR_DEFAULT_METHOD`               | enum      | `'Email'`                  | The method of a forced user without one, used only with its verified channel.                                 |
| `SECURITY_ACCOUNT_TWO_FACTOR_CODE_LENGTH`                  | integer   | `6`                        | Digits of the codes sent by email and SMS (4-10).                                                             |
| `SECURITY_ACCOUNT_TWO_FACTOR_MAX_ATTEMPTS`                 | integer   | `5`                        | Wrong codes of a challenge, revoked on the last one.                                                          |
| `SECURITY_ACCOUNT_TWO_FACTOR_REMEMBER_DEVICE_ENABLED`      | boolean   | `false`                    | Let a user who passed 2FA on a device skip it there on the next sign-ins, with a device token.                |
| `SECURITY_ACCOUNT_TWO_FACTOR_REMEMBER_DEVICE_TTL`          | duration  | `'30d'`                    | How long a device stays trusted, milliseconds or a duration string.                                           |
| `SECURITY_ACCOUNT_TWO_FACTOR_REMEMBER_DEVICE_MAX_DEVICES`  | integer   | `10`                       | The most trusted devices of a user, the oldest forgotten beyond it.                                           |
| `SECURITY_ACCOUNT_TWO_FACTOR_REMEMBER_DEVICE_ROTATE`       | boolean   | `true`                     | Replace the device token on every sign-in it skips 2FA for.                                                   |
| `SECURITY_ACCOUNT_TWO_FACTOR_TOTP_ISSUER`                  | string?   | `app.name`                 | Issuer the authenticator apps show the account under.                                                         |
| `SECURITY_ACCOUNT_TWO_FACTOR_TOTP_ENCRYPTION_KEY`          | string?   | -                          | Secret encrypting the TOTP secrets in the database, required by the `Totp` method.                            |
| `SECURITY_ACCOUNT_TWO_FACTOR_TOTP_DIGITS`                  | integer   | `6`                        | Digits of a TOTP code (6-8), `6` for every authenticator app.                                                 |
| `SECURITY_ACCOUNT_TWO_FACTOR_TOTP_PERIOD`                  | integer   | `30`                       | Seconds of a TOTP time step, `30` for every authenticator app.                                                |
| `SECURITY_ACCOUNT_TWO_FACTOR_TOTP_WINDOW`                  | integer   | `1`                        | Time steps around the current one whose codes are accepted.                                                   |
| `SECURITY_ACCOUNT_TWO_FACTOR_TOTP_SETUP_TTL`               | duration  | `600000`                   | Time to confirm a TOTP setup with its first code, milliseconds or a duration string.                          |
| `SECURITY_ACCOUNT_TWO_FACTOR_RECOVERY_CODES_ENABLED`       | boolean   | `true`                     | Enable the recovery codes, used once each instead of a 2FA code.                                              |
| `SECURITY_ACCOUNT_TWO_FACTOR_RECOVERY_CODES_COUNT`         | integer   | `10`                       | Number of recovery codes generated at once (1-100).                                                           |
| `SECURITY_ACCOUNT_TWO_FACTOR_RECOVERY_CODES_LENGTH`        | integer   | `16`                       | Characters of a recovery code (8-128), shown in groups of four.                                               |
| `SECURITY_ACCOUNT_TWO_FACTOR_RECOVERY_CODES_NOTIFY_ON_USE` | boolean   | `true`                     | Email the user when one of their recovery codes is used.                                                      |

A method is available only with its service: `Email` with a mailer, `Sms` with an SMS sender (`@appweaver/twilio`, or
`json`), and `Totp` with `SECURITY_ACCOUNT_TWO_FACTOR_TOTP_ENCRYPTION_KEY`. Changing the encryption key makes the enabled TOTP
methods unusable, so keep it with the other secrets of the deployment.
See [security](./security.md#two-factor-authentication-2fa).

#### reCAPTCHA

| Property                         | Type    | Default                                             | Description                                                                             |
| -------------------------------- | ------- | --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `SECURITY_RECAPTCHA_ENABLED`     | boolean | `false`                                             | Enable Google reCAPTCHA verification.                                                   |
| `SECURITY_RECAPTCHA_SECRET`      | string? | -                                                   | Google reCAPTCHA secret key.                                                            |
| `SECURITY_RECAPTCHA_SITE_KEY`    | string? | -                                                   | The public site key, which the forms of the authentication pages get their tokens with. |
| `SECURITY_RECAPTCHA_HEADER_NAME` | string  | `'x-recaptcha-token'`                               | Request header name for the reCAPTCHA token.                                            |
| `SECURITY_RECAPTCHA_MIN_SCORE`   | number  | `0.4`                                               | Minimum reCAPTCHA v3 score threshold (0-1).                                             |
| `SECURITY_RECAPTCHA_AUTH_ROUTES` | enum[]  | `[]`                                                | The auth routes requiring a token: `login`, `refresh`, `changePassword`.                |
| `SECURITY_RECAPTCHA_VERIFY_URL`  | string  | `'https://www.google.com/recaptcha/api/siteverify'` | Google reCAPTCHA verification endpoint URL.                                             |

#### Cloudflare Turnstile

| Property                         | Type    | Default                                                       | Description                                                                              |
| -------------------------------- | ------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `SECURITY_TURNSTILE_ENABLED`     | boolean | `false`                                                       | Enable Cloudflare Turnstile verification.                                                |
| `SECURITY_TURNSTILE_SECRET`      | string? | -                                                             | Cloudflare Turnstile secret key.                                                         |
| `SECURITY_TURNSTILE_SITE_KEY`    | string? | -                                                             | The public site key, which the forms of the authentication pages render the widget with. |
| `SECURITY_TURNSTILE_HEADER_NAME` | string  | `'x-turnstile-token'`                                         | Request header name for the Turnstile token.                                             |
| `SECURITY_TURNSTILE_AUTH_ROUTES` | enum[]  | `[]`                                                          | The auth routes requiring a token: `login`, `refresh`, `changePassword`.                 |
| `SECURITY_TURNSTILE_VERIFY_URL`  | string  | `'https://challenges.cloudflare.com/turnstile/v0/siteverify'` | Turnstile verification endpoint URL.                                                     |

#### HTTP Basic authentication

| Property                    | Type    | Default | Description                       |
| --------------------------- | ------- | ------- | --------------------------------- |
| `SECURITY_BASIC_ENABLED`    | boolean | `false` | Enable HTTP Basic authentication. |
| `SECURITY_BASIC_REALM`      | string? | -       | HTTP Basic auth realm name.       |
| `SECURITY_BASIC_PROXY_MODE` | boolean | `false` | Enable proxy mode for Basic auth. |

#### API key authentication

| Property                          | Type      | Default       | Description                                                                  |
| --------------------------------- | --------- | ------------- | ---------------------------------------------------------------------------- |
| `SECURITY_API_KEY_ENABLED`        | boolean   | `false`       | Enable API key authentication.                                               |
| `SECURITY_API_KEY_HEADER_NAME`    | string    | `'x-api-key'` | Request header name for the API key.                                         |
| `SECURITY_API_KEY_MAX_DURATION`   | duration? | -             | Maximum API key validity duration, milliseconds or a duration string.        |
| `SECURITY_API_KEY_DELIMITER`      | string    | `'AK'`        | Prefix delimiter between key ID and secret value.                            |
| `SECURITY_API_KEY_ROUTES_ENABLED` | boolean   | `true`        | Register the built-in `/api-keys` routes (JWT only), off to expose your own. |

#### JWT (JSON Web Tokens)

| Property                              | Type     | Default                            | Description                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------- | -------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SECURITY_JWT_SECRET`                 | string?  | -                                  | HMAC secret for symmetric JWT signing (HS256), 32 characters or more. If set, RSA keys are not used.                                                                                                                                                                                                                                   |
| `SECURITY_JWT_PUBLIC_KEY_PATH`        | string   | `'./storage/__keys__/public.key'`  | Path to RSA public key for JWT verification (RS256).                                                                                                                                                                                                                                                                                   |
| `SECURITY_JWT_PRIVATE_KEY_PATH`       | string   | `'./storage/__keys__/private.key'` | Path to RSA private key for JWT signing (RS256).                                                                                                                                                                                                                                                                                       |
| `SECURITY_JWT_AUTO_GENERATE_KEYS`     | boolean? | `true` in `dev`, `local`, `test`   | Generate an RSA key pair when the key files are missing; without it and without a secret the application fails to start.                                                                                                                                                                                                               |
| `SECURITY_JWT_EXPIRES_IN`             | duration | `'15m'`                            | Access token lifetime, milliseconds or a duration string of whole seconds.                                                                                                                                                                                                                                                             |
| `SECURITY_JWT_REFRESH_ENABLED`        | boolean  | `true`                             | Issue refresh tokens. With `false` a sign-in answers the access token alone (an empty `refreshToken`, a `refreshExpiresIn` of `0`), `POST /auth/refresh` and the session routes are left out and no session is kept, see [without refresh tokens](./security.md#without-refresh-tokens).                                               |
| `SECURITY_JWT_REFRESH_EXPIRES_IN`     | duration | `'30d'`                            | Refresh token lifetime, milliseconds or a duration string of whole seconds. A refresh token is used once: the refresh answers a new one, and a refresh token used again (beyond `refreshReuseGrace`) signs the user out (`refreshReuseSignOut`). Without a session store (`SECURITY_SESSION_STORE_PROVIDER=none`) keep it around `5m`. |
| `SECURITY_JWT_REFRESH_REUSE_GRACE`    | duration | `'15s'`                            | How long the refresh token a refresh replaced is still accepted, for the refreshes concurrent with its own (the tabs of a browser, a retry after a lost answer). Longer forgives slower clients and leaves a copied token usable for as long; `0` refuses a replaced token at once.                                                    |
| `SECURITY_JWT_REFRESH_REUSE_SIGN_OUT` | enum     | `'all'`                            | What a replaced refresh token used again signs out: `all` for every session of the user, whose every token is refused at once, or `session` for the session of the token alone, whose access token is still accepted until it expires (`expiresIn`).                                                                                   |

#### Auth cookies

| Property                     | Type    | Default | Description                                                                                                                                                                                                                                                                                            |
| ---------------------------- | ------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SECURITY_COOKIES_ENABLED`   | boolean | `false` | Let a browser keep the tokens in `HttpOnly` cookies: a request with the `x-auth-cookies` header gets its tokens as cookies, which authenticate the next requests, a changing one with its CSRF token in `x-csrf-token`. The bearer tokens keep working. See [security](./security.md#cookie-sessions). |
| `SECURITY_COOKIES_SAME_SITE` | enum    | `'lax'` | `SameSite` of the cookies: `lax` or `strict` for a frontend on the site of the API, `none` for one on another site, which takes `APP_HOSTNAME` on HTTPS and its origin in `CORS_ORIGIN`.                                                                                                               |
| `SECURITY_COOKIES_DOMAIN`    | string? | -       | `Domain` of the cookies, i.e. `example.com` to send them to every subdomain. By default they are sent to the host of the API only.                                                                                                                                                                     |

#### OAuth2 general

| Property                               | Type     | Default  | Description                                                                                                                                                                                                       |
| -------------------------------------- | -------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SECURITY_OAUTH2_STATE_TTL`            | duration | `600000` | OAuth2 state parameter TTL, milliseconds or a duration string.                                                                                                                                                    |
| `SECURITY_OAUTH2_REGISTRATION_ENABLED` | boolean  | `true`   | Allow registering new users via OAuth2 login. When `false`, only already existing users (matched by email) can log in via OAuth2.                                                                                 |
| `SECURITY_OAUTH2_FETCH_AVATAR_ENABLED` | boolean  | `true`   | Download the user's avatar from the OAuth2 provider during registration and pass it as `avatarFile` to `registrationData` and `registrationFiles`. Set to `false` to pass only `avatarUrl` and skip the download. |

#### OAuth2 Google

| Property                                      | Type    | Default                                           | Description                                                                                                                                |
| --------------------------------------------- | ------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `SECURITY_OAUTH2_GOOGLE_ENABLED`              | boolean | `false`                                           | Enable Google OAuth2 provider.                                                                                                             |
| `SECURITY_OAUTH2_GOOGLE_CLIENT_ID`            | string? | -                                                 | Google OAuth2 client ID.                                                                                                                   |
| `SECURITY_OAUTH2_GOOGLE_CLIENT_SECRET`        | string? | -                                                 | Google OAuth2 client secret.                                                                                                               |
| `SECURITY_OAUTH2_GOOGLE_USER_INFO_URL`        | string  | `'https://www.googleapis.com/oauth2/v2/userinfo'` | Google user info endpoint.                                                                                                                 |
| `SECURITY_OAUTH2_GOOGLE_AUTHORIZATION_PARAMS` | record  | `{}`                                              | Extra query parameters of the authorization request, i.e. `prompt:select_account`. See [security](./security.md#authorization-parameters). |

#### OAuth2 Facebook

| Property                                        | Type    | Default                           | Description                                                                                                                                   |
| ----------------------------------------------- | ------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `SECURITY_OAUTH2_FACEBOOK_ENABLED`              | boolean | `false`                           | Enable Facebook OAuth2 provider.                                                                                                              |
| `SECURITY_OAUTH2_FACEBOOK_CLIENT_ID`            | string? | -                                 | Facebook OAuth2 client ID.                                                                                                                    |
| `SECURITY_OAUTH2_FACEBOOK_CLIENT_SECRET`        | string? | -                                 | Facebook OAuth2 client secret.                                                                                                                |
| `SECURITY_OAUTH2_FACEBOOK_USER_INFO_URL`        | string  | `'https://graph.facebook.com/me'` | Facebook user info endpoint.                                                                                                                  |
| `SECURITY_OAUTH2_FACEBOOK_AUTHORIZATION_PARAMS` | record  | `{}`                              | Extra query parameters of the authorization request, i.e. `auth_type:reauthenticate`. See [security](./security.md#authorization-parameters). |

#### OAuth2 X (Twitter)

The app must be granted the email permission in the X developer portal, otherwise X refuses to return the
`confirmed_email` field and every login is rejected.

| Property                                 | Type    | Default                          | Description                                                                                                  |
| ---------------------------------------- | ------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `SECURITY_OAUTH2_X_ENABLED`              | boolean | `false`                          | Enable X OAuth2 provider. The flow always uses PKCE, which X requires.                                       |
| `SECURITY_OAUTH2_X_CLIENT_ID`            | string? | -                                | X OAuth2 client ID.                                                                                          |
| `SECURITY_OAUTH2_X_CLIENT_SECRET`        | string? | -                                | X OAuth2 client secret.                                                                                      |
| `SECURITY_OAUTH2_X_USER_INFO_URL`        | string  | `'https://api.x.com/2/users/me'` | X user info endpoint.                                                                                        |
| `SECURITY_OAUTH2_X_AUTHORIZATION_PARAMS` | record  | `{}`                             | Extra query parameters of the authorization request. See [security](./security.md#authorization-parameters). |

#### OAuth2 GitHub

| Property                                      | Type    | Default                         | Description                                                                                                                                |
| --------------------------------------------- | ------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `SECURITY_OAUTH2_GITHUB_ENABLED`              | boolean | `false`                         | Enable GitHub OAuth2 provider.                                                                                                             |
| `SECURITY_OAUTH2_GITHUB_CLIENT_ID`            | string? | -                               | GitHub OAuth2 client ID.                                                                                                                   |
| `SECURITY_OAUTH2_GITHUB_CLIENT_SECRET`        | string? | -                               | GitHub OAuth2 client secret.                                                                                                               |
| `SECURITY_OAUTH2_GITHUB_USER_INFO_URL`        | string  | `'https://api.github.com/user'` | GitHub user info endpoint.                                                                                                                 |
| `SECURITY_OAUTH2_GITHUB_AUTHORIZATION_PARAMS` | record  | `{}`                            | Extra query parameters of the authorization request, i.e. `prompt:select_account`. See [security](./security.md#authorization-parameters). |

#### OAuth2 GitLab

| Property                                      | Type    | Default                            | Description                                                                                                  |
| --------------------------------------------- | ------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `SECURITY_OAUTH2_GITLAB_ENABLED`              | boolean | `false`                            | Enable GitLab OAuth2 provider.                                                                               |
| `SECURITY_OAUTH2_GITLAB_CLIENT_ID`            | string? | -                                  | GitLab OAuth2 client ID.                                                                                     |
| `SECURITY_OAUTH2_GITLAB_CLIENT_SECRET`        | string? | -                                  | GitLab OAuth2 client secret.                                                                                 |
| `SECURITY_OAUTH2_GITLAB_BASE_URL`             | string  | `'https://gitlab.com'`             | Instance base URL for the authorize and token endpoints. Change it for self-managed GitLab.                  |
| `SECURITY_OAUTH2_GITLAB_USER_INFO_URL`        | string  | `'https://gitlab.com/api/v4/user'` | GitLab user info endpoint.                                                                                   |
| `SECURITY_OAUTH2_GITLAB_AUTHORIZATION_PARAMS` | record  | `{}`                               | Extra query parameters of the authorization request. See [security](./security.md#authorization-parameters). |

#### OAuth2 LinkedIn

| Property                                        | Type    | Default                                  | Description                                                                                                  |
| ----------------------------------------------- | ------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `SECURITY_OAUTH2_LINKEDIN_ENABLED`              | boolean | `false`                                  | Enable LinkedIn OAuth2 provider.                                                                             |
| `SECURITY_OAUTH2_LINKEDIN_CLIENT_ID`            | string? | -                                        | LinkedIn OAuth2 client ID.                                                                                   |
| `SECURITY_OAUTH2_LINKEDIN_CLIENT_SECRET`        | string? | -                                        | LinkedIn OAuth2 client secret.                                                                               |
| `SECURITY_OAUTH2_LINKEDIN_USER_INFO_URL`        | string  | `'https://api.linkedin.com/v2/userinfo'` | LinkedIn user info endpoint.                                                                                 |
| `SECURITY_OAUTH2_LINKEDIN_AUTHORIZATION_PARAMS` | record  | `{}`                                     | Extra query parameters of the authorization request. See [security](./security.md#authorization-parameters). |

#### OAuth2 Apple

Apple expects the client secret to be a short-lived ES256 JWT: either set `SECURITY_OAUTH2_APPLE_CLIENT_SECRET` to one
you generated yourself, or provide the team ID, key ID and `.p8` private key and let the framework sign one at startup.

| Property                                         | Type     | Default  | Description                                                                                                                                |
| ------------------------------------------------ | -------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `SECURITY_OAUTH2_APPLE_ENABLED`                  | boolean  | `false`  | Enable Apple OAuth2 provider.                                                                                                              |
| `SECURITY_OAUTH2_APPLE_CLIENT_ID`                | string?  | -        | Apple OAuth2 client ID (the Services ID identifier, e.g. `com.example.service`).                                                           |
| `SECURITY_OAUTH2_APPLE_CLIENT_SECRET`            | string?  | -        | Pre-generated client secret JWT. Takes precedence over the signing key settings below.                                                     |
| `SECURITY_OAUTH2_APPLE_TEAM_ID`                  | string?  | -        | Apple developer team ID.                                                                                                                   |
| `SECURITY_OAUTH2_APPLE_KEY_ID`                   | string?  | -        | Identifier of the `.p8` signing key.                                                                                                       |
| `SECURITY_OAUTH2_APPLE_PRIVATE_KEY`              | string?  | -        | Contents of the `.p8` private key (PEM). Escaped `\n` sequences are restored.                                                              |
| `SECURITY_OAUTH2_APPLE_PRIVATE_KEY_PATH`         | string?  | -        | Path to the `.p8` private key file. Used when the inline key is not set.                                                                   |
| `SECURITY_OAUTH2_APPLE_CLIENT_SECRET_EXPIRES_IN` | duration | `'180d'` | Lifetime of the generated Apple client secret, milliseconds or a duration string. Apple rejects anything above six months (`15777000000`). |
| `SECURITY_OAUTH2_APPLE_AUTHORIZATION_PARAMS`     | record   | `{}`     | Extra query parameters of the authorization request. See [security](./security.md#authorization-parameters).                               |

#### OAuth2 Microsoft

| Property                                         | Type    | Default                                 | Description                                                                                                                                |
| ------------------------------------------------ | ------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `SECURITY_OAUTH2_MICROSOFT_ENABLED`              | boolean | `false`                                 | Enable Microsoft OAuth2 provider.                                                                                                          |
| `SECURITY_OAUTH2_MICROSOFT_CLIENT_ID`            | string? | -                                       | Microsoft OAuth2 client ID (the Entra ID application ID).                                                                                  |
| `SECURITY_OAUTH2_MICROSOFT_CLIENT_SECRET`        | string? | -                                       | Microsoft OAuth2 client secret.                                                                                                            |
| `SECURITY_OAUTH2_MICROSOFT_TENANT`               | string  | `'common'`                              | Tenant used in the authorize and token endpoints: a tenant ID, `common`, `organizations` or `consumers`.                                   |
| `SECURITY_OAUTH2_MICROSOFT_USER_INFO_URL`        | string  | `'https://graph.microsoft.com/v1.0/me'` | Microsoft Graph user info endpoint.                                                                                                        |
| `SECURITY_OAUTH2_MICROSOFT_AUTHORIZATION_PARAMS` | record  | `{}`                                    | Extra query parameters of the authorization request, i.e. `prompt:select_account`. See [security](./security.md#authorization-parameters). |

#### OAuth2 Custom (OpenID Connect)

| Property                                      | Type    | Default | Description                                                                                                                       |
| --------------------------------------------- | ------- | ------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `SECURITY_OAUTH2_CUSTOM_ENABLED`              | boolean | `false` | Enable custom OpenID Connect provider.                                                                                            |
| `SECURITY_OAUTH2_CUSTOM_CLIENT_ID`            | string? | -       | Custom OAuth2 client ID.                                                                                                          |
| `SECURITY_OAUTH2_CUSTOM_CLIENT_SECRET`        | string? | -       | Custom OAuth2 client secret.                                                                                                      |
| `SECURITY_OAUTH2_CUSTOM_ISSUER`               | string? | -       | OpenID Connect issuer URL (used for discovery).                                                                                   |
| `SECURITY_OAUTH2_CUSTOM_AUTHORIZATION_PARAMS` | record  | `{}`    | Extra query parameters of the authorization request, i.e. `prompt:login`. See [security](./security.md#authorization-parameters). |

### Database (DATABASE\_\*)

| Property                                | Type     | Default                      | Description                                                                                                                                                                         |
| --------------------------------------- | -------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_TYPE`                         | enum?    | -                            | Database type. Values: `sqlite`, `postgresql`, `mysql`, `sqlserver`.                                                                                                                |
| `DATABASE_URL`                          | string   | `''`                         | Database connection URL/DSN the application queries the data with.                                                                                                                  |
| `DATABASE_MIGRATION_URL`                | string   | `''`                         | Connection URL/DSN of the migrations and the `weaver migrate` setup, `''` for the URL.                                                                                              |
| `DATABASE_MANAGED`                      | boolean  | `true`                       | Whether the application manages the database: `false` when another application migrates and seeds it ([database.md](./database.md#a-database-another-application-manages)).         |
| `DATABASE_SCHEMA_SOURCE`                | enum     | `'models'`                   | Where `weaver generate` takes the Prisma schema from: `models`, or `database` to read the one of another system, never managed.                                                     |
| `DATABASE_KEEP_TABLES`                  | enum[]   | `[]`                         | Framework tables kept while their feature is off: `ApiKey`, `OneTimeToken`, `AuthSession`, `ConnectedAccount`, `TwoFactorMethod`, `AuditLog`.                                       |
| `DATABASE_SCHEMA_PATH`                  | string   | `'./database/schema.prisma'` | Path to Prisma schema file.                                                                                                                                                         |
| `DATABASE_MIGRATIONS_DIR_PATH`          | string   | `'./database/migrations'`    | Path to database migrations directory.                                                                                                                                              |
| `DATABASE_SEEDERS_DIR_PATH`             | string   | `'./database/seeders'`       | Path to database seeders directory.                                                                                                                                                 |
| `DATABASE_SEEDERS_STRICT_CHECKSUMS`     | boolean  | `false`                      | Warn about a seeder changed after it ran, until `weaver seed --fix-warnings` records its new checksum, instead of recording it.                                                     |
| `DATABASE_SQL_DIR_PATH`                 | string   | `'./database/sql'`           | Path to the SQL migrations directory, applied by `weaver migrate` after the Prisma migrations.                                                                                      |
| `DATABASE_CLIENT_OUTPUT_DIR_PATH`       | string   | `'./database/client'`        | Path for generated Prisma client output.                                                                                                                                            |
| `DATABASE_CLIENT_MODULE`                | string   | `''`                         | Module the Prisma client is loaded from instead of the generated one, i.e. `@acme/domain/client`.                                                                                   |
| `DATABASE_TRANSACTION_MAX_WAIT`         | duration | `2000`                       | Max wait time for acquiring a transaction lock, milliseconds or a duration string.                                                                                                  |
| `DATABASE_TRANSACTION_TIMEOUT`          | duration | `5000`                       | Transaction timeout, milliseconds or a duration string.                                                                                                                             |
| `DATABASE_AI_DANGEROUS_ACTIONS_ENABLED` | boolean  | `true`                       | Allow an AI agent to run dangerous Prisma actions, i.e. reset (disable for production).                                                                                             |
| `DATABASE_LOG_EVENTS`                   | enum[]   | `[]`                         | List of database events to log. Values: `query`, `info`, `warn`, `error`                                                                                                            |
| `DATABASE_SLOW_QUERY_THRESHOLD`         | duration | `0`                          | Duration from which a query is logged as a warning by the `database` logger, milliseconds or a duration string, `0` to disable it.                                                  |
| `DATABASE_SQLITE_JOURNAL_MODE`          | enum?    | -                            | Journal mode of a SQLite database: `wal` for faster writes, `delete` for the default of SQLite; unset, the file keeps its mode ([database.md](./database.md#sqlite-in-production)). |
| `DATABASE_REQUIRED_ON_START`            | boolean  | `false`                      | Fail the start when the database cannot be reached, instead of logging the error and serving the requests until it can.                                                             |
| `DATABASE_PROVIDER`                     | string   | `'auto'`                     | `auto` or `prisma`, or `none` for an application without a database.                                                                                                                |

The application starts and keeps running while the database is unreachable, whatever its type. The connection is
checked on startup, an unreachable database is logged as an error naming its URL without the password, and its queries
fail until it is reachable again.

`DATABASE_REQUIRED_ON_START=true` fails the start instead, with a `DATABASE_UNAVAILABLE` error naming the same URL: a
wrong host or password stops the deployment rather than an instance answering its requests with errors. It checks the
start only, so a database lost later still fails its queries until it is back, and an orchestrator restarting the
instances restarts them until the database is reachable.

### File storage (STORAGE\_\*)

| Property                     | Type     | Default                       | Description                                                                                                                                                                                                                                                                               |
| ---------------------------- | -------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STORAGE_PATH`               | string   | `'./storage'`                 | Base directory for file storage.                                                                                                                                                                                                                                                          |
| `STORAGE_RESERVED_PATHS`     | string[] | `['__keys__']`                | Paths inside the storage directory that files can never be stored under. Each entry is a directory or a full file name relative to `STORAGE_PATH`, matched case-insensitively (no wildcards). Violations fail on startup for configured name patterns, and with a `400` error at runtime. |
| `STORAGE_NAME_PATTERN`       | string   | `'{name}-{hash}.{extension}'` | File naming pattern for stored files.                                                                                                                                                                                                                                                     |
| `STORAGE_CACHE_TTL`          | duration | `86400000`                    | File storage cache TTL, milliseconds or a duration string.                                                                                                                                                                                                                                |
| `STORAGE_URL_TTL`            | duration | `900000`                      | How long the URL of a storage serving its files directly (i.e. a signed URL) is valid, milliseconds or a duration string.                                                                                                                                                                 |
| `STORAGE_FILES_ROUTE_PREFIX` | string   | `'/files'`                    | URL prefix for file access routes.                                                                                                                                                                                                                                                        |
| `STORAGE_PROVIDER`           | string   | `'auto'`                      | `auto` (`s3` with `@appweaver/s3`, otherwise `local`), `local`, `s3`, `none`, or a module path.                                                                                                                                                                                           |

### S3 storage (STORAGE_S3\_\*)

The keys of `@appweaver/s3`, storing the files in a bucket of AWS S3 or of a service with its API (Cloudflare R2,
SeaweedFS, Google Cloud Storage, ...) instead of the disk of one machine, see [storage.md](./storage.md#s3-storage). They
are read only while the `s3` storage is selected.

| Property                       | Type     | Default       | Description                                                                                                                                                                                                                                  |
| ------------------------------ | -------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STORAGE_S3_BUCKET`            | string?  | -             | Bucket the files are stored in, required by the `s3` storage. The application never creates it.                                                                                                                                              |
| `STORAGE_S3_REGION`            | string   | `'us-east-1'` | Region of the bucket, `auto` for Cloudflare R2.                                                                                                                                                                                              |
| `STORAGE_S3_ENDPOINT`          | string?  | -             | URL of an S3-compatible service, i.e. `https://<account>.r2.cloudflarestorage.com`, a SeaweedFS server or `https://storage.googleapis.com`. AWS S3 when unset.                                                                               |
| `STORAGE_S3_ACCESS_KEY_ID`     | string?  | -             | Access key ID of the account. Unset with its secret, the credentials of the AWS environment are used: the IAM role of the pod or the instance, or `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`.                                           |
| `STORAGE_S3_SECRET_ACCESS_KEY` | string?  | -             | Secret access key of the access key ID, set with it.                                                                                                                                                                                         |
| `STORAGE_S3_FORCE_PATH_STYLE`  | boolean  | `false`       | Address the bucket as a path of the endpoint (`https://host/bucket`) instead of a subdomain of it, as a self-hosted server needs.                                                                                                            |
| `STORAGE_S3_PREFIX`            | string?  | -             | Prefix of the object keys, i.e. `my-app/production`, for a bucket shared by several applications or environments.                                                                                                                            |
| `STORAGE_S3_SIGNED_URLS`       | boolean  | `true`        | Redirect the downloads to a signed URL of the bucket, valid for `STORAGE_URL_TTL` (7 days at most), instead of streaming the files through the server. `false` when the clients cannot reach the endpoint, i.e. a server inside the cluster. |
| `STORAGE_S3_TIMEOUT`           | duration | `10000`       | How long connecting to the service and the answer to a request may take before they fail, milliseconds or a duration string. The transfer of a file is not limited by it.                                                                    |

### File versions (STORAGE_VERSIONS\_\*)

| Property                     | Type      | Default | Description                                                                                                                                                                                                        |
| ---------------------------- | --------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `STORAGE_VERSIONS_ENABLED`   | boolean   | `false` | Keep the previous versions of the files when a file is uploaded again, and register the routes listing and deleting them. The `versions` of a file field overrides the limits, `false` turns it off for the field. |
| `STORAGE_VERSIONS_MAX_COUNT` | integer   | `10`    | The most versions of a file kept, the current one included, `0` for no limit.                                                                                                                                      |
| `STORAGE_VERSIONS_MAX_AGE`   | duration? | -       | How long a version is kept once replaced, milliseconds or a duration string (`'30d'`), kept until `MAX_COUNT` drops it when unset.                                                                                 |

### File processing (STORAGE_PROCESSING\_\*)

The files of the fields processed in the background (`processing: 'background'` of their `image`, `audio` or `video`,
or `IMAGE_PROCESSING`, `AUDIO_PROCESSING` and `VIDEO_PROCESSING`), see [storage.md](./storage.md#background-processing).

| Property                         | Type     | Default | Description                                                                                                                                                      |
| -------------------------------- | -------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STORAGE_PROCESSING_WORKER`      | boolean  | `true`  | Process the files of the `fileProcessing` queue in this instance, `false` for the instances leaving them to another one, i.e. the API instances beside a worker. |
| `STORAGE_PROCESSING_CONCURRENCY` | integer  | `2`     | The most files this instance processes in the background at once.                                                                                                |
| `STORAGE_PROCESSING_ATTEMPTS`    | integer  | `3`     | How many times the processing of a file is tried before it is marked `failed`. A file that is not of its type fails at once.                                     |
| `STORAGE_PROCESSING_STALE_AFTER` | duration | `'15m'` | How long a file stays `pending` or `processing` before the `fileProcessing` maintenance job sends it to the queue again, i.e. after a restart lost its job.      |
| `STORAGE_PROCESSING_TEMP_DIR`    | string?  | -       | Directory of the temporary files of the files being processed, the temporary directory of the system when unset.                                                 |

### Image processing (IMAGE\_\*)

| Property           | Type    | Default    | Description                                                                                                                                                                      |
| ------------------ | ------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IMAGE_PROVIDER`   | string  | `'auto'`   | Image processor of the uploads: `auto` (`sharp` with `@appweaver/sharp`, otherwise none, keeping the images as uploaded), `sharp`, `none`, or a module path.                     |
| `IMAGE_PROCESSING` | enum    | `'inline'` | When the images are processed: `inline` in the upload, or `background` by a job of the queue, the upload answering at once. The `image.processing` of a file field overrides it. |
| `IMAGE_MAX_PIXELS` | integer | `65000000` | The most pixels of an uploaded image, its width times its height, a larger one rejected before it is decoded. The `image.maxPixels` of a file field overrides it.                |

### Audio processing (AUDIO\_\*)

| Property           | Type   | Default    | Description                                                                                                                                                                     |
| ------------------ | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUDIO_PROVIDER`   | string | `'auto'`   | Audio processor of the uploads: `auto` (`ffmpeg` with `@appweaver/ffmpeg`, otherwise none, keeping the audio as uploaded), `ffmpeg`, `none`, or a module path.                  |
| `AUDIO_PROCESSING` | enum   | `'inline'` | When the audio is transcoded: `inline` in the upload, or `background` by a job of the queue, the upload answering at once. The `audio.processing` of a file field overrides it. |

### Video processing (VIDEO\_\*)

| Property           | Type   | Default        | Description                                                                                                                                                                       |
| ------------------ | ------ | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VIDEO_PROVIDER`   | string | `'auto'`       | Video processor of the uploads: `auto` (`ffmpeg` with `@appweaver/ffmpeg`, otherwise none, keeping the videos as uploaded), `ffmpeg`, `none`, or a module path.                   |
| `VIDEO_PROCESSING` | enum   | `'background'` | When the videos are transcoded: `background` by a job of the queue, the upload answering at once, or `inline` in the upload. The `video.processing` of a file field overrides it. |

### FFmpeg (FFMPEG\_\*)

The keys of `@appweaver/ffmpeg`, which runs the `ffmpeg` and `ffprobe` binaries installed on the machine or in the
container image (`apt-get install ffmpeg`). An instance transcoding the audio or the videos of a file field fails to
start when one of them cannot be run, never one leaving them all to a worker instance (`STORAGE_PROCESSING_WORKER`).

| Property               | Type     | Default     | Description                                                                                                        |
| ---------------------- | -------- | ----------- | ------------------------------------------------------------------------------------------------------------------ |
| `FFMPEG_PATH`          | string   | `'ffmpeg'`  | The `ffmpeg` binary, a name found in the `PATH` or a path.                                                         |
| `FFMPEG_PROBE_PATH`    | string   | `'ffprobe'` | The `ffprobe` binary, a name found in the `PATH` or a path.                                                        |
| `FFMPEG_TIMEOUT`       | duration | `'5m'`      | The longest a run of `ffmpeg` takes before it is stopped and the upload fails, milliseconds or a duration string.  |
| `FFMPEG_VIDEO_TIMEOUT` | duration | `'30m'`     | The longest the transcoding of a video takes before it is stopped and fails, milliseconds or a duration string.    |
| `FFMPEG_CONCURRENCY`   | integer  | `2`         | The most files of a media type processed at once, the others waiting for their turn.                               |
| `FFMPEG_TEMP_DIR`      | string?  | -           | Directory of the temporary files of the uploads being processed, the temporary directory of the system when unset. |

### Memory (MEMORY\_\*)

The key-value store with locks behind the cache, the rate limit, the memory security and session stores and the BullMQ
queue: kept in the process (`memory`) or in Redis (`redis`).

| Property                                 | Type     | Default                      | Description                                                                                                        |
| ---------------------------------------- | -------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `MEMORY_PROVIDER`                        | string   | `'auto'`                     | `auto` (`redis` with `@appweaver/redis`, otherwise `memory`), `memory`, `redis`, or a module path.                 |
| `MEMORY_MAX_SIZE`                        | size?    | -                            | Maximum size of the in-memory store, bytes or a size string (`'64MB'`). Unlimited when unset.                      |
| `MEMORY_REDIS_URL`                       | string   | `'redis://localhost:6379/0'` | Redis connection URL of the `redis` provider (`config.memory.redis.url`).                                          |
| `MEMORY_REDIS_COMMAND_TIMEOUT`           | duration | `200`                        | How long a command waits for its reply before it fails, milliseconds or a duration string, `0` waits indefinitely. |
| `MEMORY_REDIS_CIRCUIT_BREAKER_THRESHOLD` | integer  | `5`                          | Consecutive failed commands opening the circuit breaker, `0` disables it.                                          |
| `MEMORY_REDIS_CIRCUIT_BREAKER_COOLDOWN`  | duration | `10000`                      | How long the open circuit breaker skips Redis before probing it, milliseconds or a duration string.                |

The application starts and keeps running while Redis is unreachable. Connections reconnect in the background, each
outage and recovery is logged once, and commands fail right away instead of waiting for the reconnection, or after
`MEMORY_REDIS_COMMAND_TIMEOUT` when Redis stops answering. The timeout fails only a command Redis did not answer: when
the event loop was blocked past it, i.e. while the application starts, the reply that arrived meanwhile is read first.
After `MEMORY_REDIS_CIRCUIT_BREAKER_THRESHOLD` such failures in a row the circuit breaker skips Redis (`isAvailable()` is `false`) until a probe after the cooldown, or a
reconnection, succeeds. The failures are `MEMORY_UNAVAILABLE` errors (`503`). By default the cache falls back to the
database (see `CACHE_SKIP_ON_ERROR`), rate limiting is skipped except on the secure routes (see
`RATE_LIMIT_SECURE_SKIP_ON_ERROR`), and queues throw (see [queue.md](./queue.md#unavailable-backend)). The BullMQ
connections have neither the timeout nor the breaker, which would fail their blocking commands.

### Cache (CACHE\_\*)

| Property                      | Type     | Default            | Description                                                                              |
| ----------------------------- | -------- | ------------------ | ---------------------------------------------------------------------------------------- |
| `CACHE_ENABLED`               | boolean  | `true`             | Enable the caching system.                                                               |
| `CACHE_CLEAN_START`           | boolean  | `false`            | Clear all cache entries on application startup.                                          |
| `CACHE_KEY_PREFIX`            | string   | `'cache:'`         | Prefix prepended to all cache keys.                                                      |
| `CACHE_MAX_ITEMS`             | integer  | `1000`             | Maximum number of items in the cache.                                                    |
| `CACHE_MAX_SIZE`              | size?    | -                  | Maximum size used by the cache, bytes or a size string (`'64MB'`). Unlimited when unset. |
| `CACHE_DEFAULT_TTL`           | duration | `5000`             | Default time-to-live of the cache entries, milliseconds or a duration string.            |
| `CACHE_EVICTION_GRACE_PERIOD` | duration | `1000`             | Grace period before evicting the expired items, milliseconds or a duration string.       |
| `CACHE_EVICTION_STRATEGY`     | enum     | `'LRU'`            | Eviction strategy. Values: `LRU`, `LFU`, `FIFO`.                                         |
| `CACHE_EVICTION_DEFERRED`     | boolean  | `false`            | Defer eviction to a background process.                                                  |
| `CACHE_INVALIDATION_STRATEGY` | enum     | `'expire-related'` | Invalidation strategy. Values: `expire-related`, `expire-all`, `none`.                   |
| `CACHE_INVALIDATION_DEFERRED` | boolean  | `false`            | Defer invalidation to a background process.                                              |
| `CACHE_SKIP_ON_ERROR`         | boolean  | `true`             | Return empty results instead of failing when the cache backend errors.                   |
| `CACHE_PROVIDER`              | string   | `'auto'`           | `auto` or `memory` (stored in the `Memory` provider), `none`, or a module path.          |

### Time series (TIMESERIES\_\*)

The store of the `series` fields of the models, see [timeseries.md](./timeseries.md).

| Property                             | Type     | Default        | Description                                                                                                                                                                                 |
| ------------------------------------ | -------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TIMESERIES_INGEST`                  | enum     | `'direct'`     | How the points are written: `direct`, `queue` (by a queue worker), or `auto` (queued on a durable queue only). A model overrides it with `seriesOptions.ingest`.                            |
| `TIMESERIES_MAX_POINTS_PER_WRITE`    | integer  | `5000`         | Maximum number of points a write accepts.                                                                                                                                                   |
| `TIMESERIES_MAX_POINTS_PER_QUERY`    | integer  | `10000`        | Maximum number of points a query returns, and its default limit.                                                                                                                            |
| `TIMESERIES_MAX_RESOURCES_PER_QUERY` | integer  | `100`          | Maximum number of resources a query or a write of many resources covers.                                                                                                                    |
| `TIMESERIES_QUEUE_NAME`              | string   | `'timeseries'` | Name of the queue the queued points are sent to.                                                                                                                                            |
| `TIMESERIES_QUEUE_BATCH_SIZE`        | integer  | `1000`         | Maximum number of points of a queue job, a larger write is split into several jobs.                                                                                                         |
| `TIMESERIES_QUEUE_CONCURRENCY`       | integer  | `1`            | Number of jobs the worker writes at once.                                                                                                                                                   |
| `TIMESERIES_QUEUE_WORKER`            | boolean  | `true`         | Run the worker writing the queued points in this instance, `false` for an instance only queueing them.                                                                                      |
| `TIMESERIES_ACCESS_CACHE_TTL`        | duration | `0`            | How long the routes keep the result of the access check of a resource, milliseconds or a duration string, so a frequent writer is not checked on every request, `0` to check every request. |
| `TIMESERIES_PROVIDER`                | string   | `'auto'`       | `auto` (the driver of an enabled module, otherwise `database` with `@appweaver/data`), `database`, `timescale`, `memory`, `none`, or a module path.                                         |

#### Database (TIMESERIES_DATABASE\_\*)

The `database` provider (`config.timeseries.database`), of `@appweaver/data`. The retention is overridden by the
`seriesOptions.retention` of a model.

| Property                        | Type      | Default | Description                                                                                                                                                                                            |
| ------------------------------- | --------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TIMESERIES_DATABASE_RETENTION` | duration? | -       | How long the `database` provider keeps the points, milliseconds or a duration string of whole seconds (`'365d'`), overridden by the `seriesOptions.retention` of a model, every point kept when unset. |

#### TimescaleDB (TIMESERIES_TIMESCALE\_\*)

The `timescale` provider (`config.timeseries.timescale`), of `@appweaver/data`. The durations are overridden by the
`seriesOptions` of a model.

| Property                              | Type      | Default | Description                                                                                                                                                                                     |
| ------------------------------------- | --------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TIMESERIES_TIMESCALE_CHUNK_INTERVAL` | duration  | `'7d'`  | Time range of a chunk of the hypertables, milliseconds or a duration string of whole seconds (`'7d'`), overridden by the `seriesOptions.chunkInterval` of a model.                              |
| `TIMESERIES_TIMESCALE_COMPRESS_AFTER` | duration? | -       | Age from which the chunks are compressed, milliseconds or a duration string of whole seconds (`'30d'`), overridden by the `seriesOptions.compressAfter` of a model, none compressed when unset. |
| `TIMESERIES_TIMESCALE_RETENTION`      | duration? | -       | Age from which the chunks are dropped, milliseconds or a duration string of whole seconds (`'365d'`), overridden by the `seriesOptions.retention` of a model, every point kept when unset.      |
| `TIMESERIES_TIMESCALE_SETUP_TIMEOUT`  | duration  | `60000` | Maximum time the hypertables and their policies take to set up at startup, milliseconds or a duration string.                                                                                   |

### Spatial (SPATIAL\_\*)

How the spatial fields of the models are queried, of `@appweaver/data`, see [spatial.md](./spatial.md). Changing the
provider changes the generated schema.

| Property                 | Type     | Default  | Description                                                                                                                                                                                   |
| ------------------------ | -------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SPATIAL_PROVIDER`       | enum     | `'auto'` | How `_near`, `_within` and `_intersects` are matched: `auto` (`postgis` on PostgreSQL, `database` otherwise), `postgis` (PostgreSQL with PostGIS) or `database` (every database).             |
| `SPATIAL_MAX_CANDIDATES` | integer  | `10000`  | Maximum number of records a `_near`, `_within` or `_intersects` filter matches, at most `2000` on SQL Server.                                                                                 |
| `SPATIAL_MAX_VERTICES`   | integer  | `10000`  | Maximum number of positions of a geometry, written or given to a spatial filter.                                                                                                              |
| `SPATIAL_SETUP_TIMEOUT`  | duration | `60000`  | Maximum time, milliseconds or a duration string the `postgis` provider takes to create its triggers and write the geometries missing at startup, raised for the first start on a large table. |

### Audit log (AUDIT\_\*)

The requests and the changes of the records, in the `AuditLog` and `AuditChange` tables (see
[audit.md](audit.md)). Every category has its own `ENABLED` and `RETENTION`, an empty retention falling back to
`AUDIT_RETENTION`.

| Property                  | Type      | Default     | Description                                                                                                                                                     |
| ------------------------- | --------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUDIT_ENABLED`           | boolean   | `false`     | Record the requests and the changes of the records.                                                                                                             |
| `AUDIT_RETENTION`         | duration  | `'90d'`     | How long the entries are kept, milliseconds or a duration string (`'90d'`), overridden by the `retention` of a category, `0` to keep them all.                  |
| `AUDIT_FLUSH_INTERVAL`    | duration  | `'1s'`      | How often the buffered entries are written to the database, milliseconds or a duration string.                                                                  |
| `AUDIT_BATCH_SIZE`        | integer   | `100`       | The buffered entries written at once without waiting for the flush interval.                                                                                    |
| `AUDIT_MAX_BUFFER`        | integer   | `10000`     | The most rows buffered, an entry and each of its changes, the oldest entries dropped beyond it (`appweaver.audit.dropped`).                                     |
| `AUDIT_WRITE_VIA`         | enum      | `'direct'`  | How the batches are written: `direct` to the database, or `queue` as jobs of the `audit` queue.                                                                 |
| `AUDIT_WRITE_WORKER`      | boolean   | `true`      | Write the batches of the `audit` queue in this instance (`audit.writeVia: 'queue'`).                                                                            |
| `AUDIT_EXCLUDE_MODELS`    | string[]  | `[]`        | Models whose requests and changes are left out.                                                                                                                 |
| `AUDIT_EXCLUDE_ACTIONS`   | string[]  | `[]`        | Actions left out, of every model (`find`, `export`, `auth.refresh`) or of one (`Post.update`).                                                                  |
| `AUDIT_EXCLUDE_PATHS`     | string[]  | `[]`        | URL paths left out, exact or a prefix ending with `*`. The health check, Swagger, static file and template preview routes always are.                           |
| `AUDIT_REDACT_KEYS`       | string[]  | `['code']`  | Key and field names redacted besides the hidden and `redact` fields and the names of secrets (`password`, `token`, `apiKey`, ...), compared case-insensitively. |
| `AUDIT_ANONYMIZE_IP`      | boolean   | `false`     | Record the client addresses without their last octet (IPv4) or last 80 bits (IPv6).                                                                             |
| `AUDIT_MAX_VALUE_SIZE`    | integer   | `2048`      | The longest value of a field in a diff or a body, in characters of its JSON, a longer one truncated.                                                            |
| `AUDIT_REQUEST_BODY`      | boolean   | `false`     | Record the JSON bodies of the requests other than the reading ones, their secrets redacted.                                                                     |
| `AUDIT_CHANGES_ENABLED`   | boolean   | `true`      | Record the changed fields of the records the resource services create, update and delete (`AuditChange`).                                                       |
| `AUDIT_CHANGES_RETENTION` | duration? | -           | How long the entries of the changes made outside of a request (jobs, tasks) are kept, milliseconds or a duration string, `audit.retention` when unset.          |
| `AUDIT_AUTH_ENABLED`      | boolean   | `true`      | Record the requests of the authentication and account routes, failed ones included.                                                                             |
| `AUDIT_AUTH_RETENTION`    | duration? | -           | How long the entries are kept, milliseconds or a duration string, `audit.retention` when unset.                                                                 |
| `AUDIT_READ_ENABLED`      | boolean   | `false`     | Record the reading requests: `find`, `query`, `aggregate`, `export` and the `GET` routes.                                                                       |
| `AUDIT_READ_RETENTION`    | duration? | -           | How long the entries are kept, milliseconds or a duration string, `audit.retention` when unset.                                                                 |
| `AUDIT_WRITE_ENABLED`     | boolean   | `true`      | Record the writing requests: create, update, delete, bulk, file and the routes of the other methods.                                                            |
| `AUDIT_WRITE_RETENTION`   | duration? | -           | How long the entries are kept, milliseconds or a duration string, `audit.retention` when unset.                                                                 |
| `AUDIT_CUSTOM_ENABLED`    | boolean   | `true`      | Record the entries the application adds with `AuditService.record`.                                                                                             |
| `AUDIT_CUSTOM_RETENTION`  | duration? | -           | How long the entries are kept, milliseconds or a duration string, `audit.retention` when unset.                                                                 |
| `AUDIT_ROUTES_ENABLED`    | boolean   | `false`     | Serve the read-only routes of the audit log (`/audit-logs`, `/audit-changes`: `find`, `query`), with the service and the policy of the models.                  |
| `AUDIT_ROUTES_ROLES`      | string[]  | `['Admin']` | The roles allowed to read them.                                                                                                                                 |

### Tenancy (TENANCY\_\*)

The records of the application belonging to tenants, of `@appweaver/data`, see
[security.md](./security.md#multitenancy). Changing it changes the generated schema.

| Property                   | Type    | Default         | Description                                                                                                                                                                                                              |
| -------------------------- | ------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `TENANCY_ENABLED`          | boolean | `false`         | Enable the tenancy: the `Tenant` model, the `tenantId` column of the models of the application (unless a model sets `tenant: false`), and the requests reading and writing the records of the tenant of their user only. |
| `TENANCY_SCOPE_BY_DEFAULT` | boolean | `true`          | Whether a model of the application belongs to a tenant unless it sets `tenant: false`. With `false` only the auth model and the models setting `tenant: true` do.                                                        |
| `TENANCY_HEADER_NAME`      | string  | `'X-Tenant-Id'` | The request header naming the tenant a user reading every tenant (`allTenantsAccess` of `createAuthService`) acts in.                                                                                                    |

### Job queue (QUEUE\_\*)

| Property                     | Type      | Default   | Description                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------- | --------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `QUEUE_KEEP_COMPLETED_COUNT` | integer   | `0`       | Number of completed jobs to retain in the queue.                                                                                                                                                                                                                                                                                                       |
| `QUEUE_KEEP_COMPLETED`       | duration? | -         | How long the completed jobs are kept, milliseconds or a duration string (`'1h'`). Unlimited when unset.                                                                                                                                                                                                                                                |
| `QUEUE_KEEP_FAILED_COUNT`    | integer   | `50`      | Number of failed jobs to retain in the queue.                                                                                                                                                                                                                                                                                                          |
| `QUEUE_KEEP_FAILED`          | duration? | -         | How long the failed jobs are kept, milliseconds or a duration string (`'7d'`). Unlimited when unset.                                                                                                                                                                                                                                                   |
| `QUEUE_RETRY_ATTEMPTS`       | integer   | `3`       | Number of retry attempts for failed jobs.                                                                                                                                                                                                                                                                                                              |
| `QUEUE_RETRY_BACKOFF`        | duration  | `3000`    | Initial backoff delay between retries, milliseconds or a duration string.                                                                                                                                                                                                                                                                              |
| `QUEUE_RETRY_BACKOFF_TYPE`   | enum      | `'fixed'` | Retry backoff type. Values: `fixed`, `exponential`.                                                                                                                                                                                                                                                                                                    |
| `QUEUE_WAIT_TIMEOUT`         | duration  | `30000`   | How long a caller waits for the result of a job it sent, i.e. a text message sent with `sendAndWait`, before it fails with `QUEUE_JOB_TIMEOUT`, milliseconds or a duration string.                                                                                                                                                                     |
| `QUEUE_WORKERS`              | boolean   | `true`    | Process the jobs in this instance, `false` for an instance only sending them, i.e. the API instances beside a worker instance: no worker it adds runs, the ones of the framework (emails, SMS, files, audit, payments, ...) included. It needs a queue the instances share (`bullmq`): the `memory` queue fails to start with `CONFIGURATION_INVALID`. |
| `QUEUE_PROVIDER`             | string    | `'auto'`  | `auto` (`bullmq` with `@appweaver/bullmq`, otherwise `memory`), `memory`, `bullmq`, `none`, or a module path.                                                                                                                                                                                                                                          |
| Property                     | Type      | Default   | Description                                                                                                                                                                                                                                                                                                                                            |
| `MAINTENANCE_ENABLED`        | boolean   | `true`    | Run the maintenance jobs on their schedule in this instance, `false` for the instances leaving them to another one or to `weaver run maintenance`.                                                                                                                                                                                                     |
| `MAINTENANCE_BATCH_SIZE`     | integer   | `1000`    | The most records a delete of a job removes at once, so a purge never holds a long lock.                                                                                                                                                                                                                                                                |
| `MAINTENANCE_LOCK_TTL`       | duration  | `'1h'`    | How long a run holds the lock keeping the other instances from running the job, released when it ends.                                                                                                                                                                                                                                                 |
| `MAINTENANCE_JOBS`           | record    | `{}`      | The `schedule` (an interval, or a cron expression needing the `Scheduler`) and the `enabled` switch of each job by its name, i.e. `MAINTENANCE_JOBS_AUDIT_RETENTION_SCHEDULE=0 3 * * *`.                                                                                                                                                               |

### Scheduler (SCHEDULER\_\*)

| Property                   | Type    | Default  | Description                                                                               |
| -------------------------- | ------- | -------- | ----------------------------------------------------------------------------------------- |
| `SCHEDULER_AUTO_START_JOB` | boolean | `true`   | Auto-start scheduled jobs on application startup.                                         |
| `SCHEDULER_PROVIDER`       | string  | `'auto'` | `auto` (`cron` with `@appweaver/cron`, otherwise none), `cron`, `none`, or a module path. |

### Events (EVENTS\_\*)

| Property               | Type    | Default  | Description                             |
| ---------------------- | ------- | -------- | --------------------------------------- |
| `EVENTS_MAX_LISTENERS` | integer | `20`     | Maximum event listeners per event type. |
| `EVENTS_PROVIDER`      | string  | `'auto'` | `auto` or `node`, or a module path.     |

### Pub/sub (PUBSUB\_\*)

The publish/subscribe of the messages every instance receives, i.e. the events of the realtime connections.

| Property                      | Type   | Default        | Description                                                                                                |
| ----------------------------- | ------ | -------------- | ---------------------------------------------------------------------------------------------------------- |
| `PUBSUB_PROVIDER`             | string | `'auto'`       | `auto` (`redis` with `@appweaver/redis`, otherwise `memory`), `memory`, `redis`, `none`, or a module path. |
| `PUBSUB_REDIS_CHANNEL_PREFIX` | string | `'appweaver:'` | Prefix of the Redis channels the messages are published to, on the server of `MEMORY_REDIS_URL`. (redis)   |

### Realtime (REALTIME\_\*)

The realtime connections of `@appweaver/realtime` ([realtime.md](./realtime.md)).

| Property                                    | Type     | Default       | Description                                                                                                                                                                                                                                                                           |
| ------------------------------------------- | -------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REALTIME_ENABLED`                          | boolean  | `true`        | Enable the realtime routes: the tickets, the event streams, the WebSocket and the actions.                                                                                                                                                                                            |
| `REALTIME_ROUTE_PREFIX`                     | string   | `'/realtime'` | Prefix of the realtime routes, under the API prefix.                                                                                                                                                                                                                                  |
| `REALTIME_SSE_ENABLED`                      | boolean  | `true`        | Enable the Server-Sent Events transport (`GET <prefix>/events`).                                                                                                                                                                                                                      |
| `REALTIME_WEBSOCKET_ENABLED`                | boolean  | `true`        | Enable the WebSocket transport (`GET <prefix>/ws`).                                                                                                                                                                                                                                   |
| `REALTIME_ANONYMOUS_ENABLED`                | boolean  | `false`       | Allow the anonymous clients: connections without a ticket and HTTP action calls without credentials, limited to the `public` channels and actions.                                                                                                                                    |
| `REALTIME_TICKET_TTL`                       | duration | `30000`       | How long a connection ticket is valid for, used once, milliseconds or a duration string.                                                                                                                                                                                              |
| `REALTIME_HEARTBEAT_INTERVAL`               | duration | `25000`       | Time between the heartbeats of a connection, a WebSocket ping or an SSE comment, milliseconds or a duration string.                                                                                                                                                                   |
| `REALTIME_CONNECTION_MAX_AGE`               | duration | `3600000`     | How long a connection stays open before the client has to reconnect with a new ticket, closed earlier when the token it was opened with expires, milliseconds or a duration string, `0` for no limit.                                                                                 |
| `REALTIME_MAX_CONNECTIONS`                  | integer  | `10000`       | Maximum number of open connections of the instance, `0` for no limit.                                                                                                                                                                                                                 |
| `REALTIME_MAX_CONNECTIONS_PER_USER`         | integer  | `10`          | Maximum number of open connections of a user on the instance, `0` for no limit.                                                                                                                                                                                                       |
| `REALTIME_MAX_ANONYMOUS_CONNECTIONS_PER_IP` | integer  | `10`          | Maximum number of open anonymous connections of an IP address on the instance, `0` for no limit (the IP of `SERVER_TRUST_PROXY`).                                                                                                                                                     |
| `REALTIME_MAX_SUBSCRIPTIONS`                | integer  | `50`          | Maximum number of subscriptions of a connection.                                                                                                                                                                                                                                      |
| `REALTIME_MAX_MESSAGE_SIZE`                 | size     | `'64KB'`      | Maximum size of a WebSocket message of a client, bytes or a size string.                                                                                                                                                                                                              |
| `REALTIME_SEND_BUFFER_LIMIT`                | size     | `'1MB'`       | Size a connection may have waiting to be sent before it is closed as too slow, bytes or a size string.                                                                                                                                                                                |
| `REALTIME_MESSAGE_RATE_LIMIT`               | integer  | `20`          | Maximum number of WebSocket messages a client sends per second, `0` for no limit.                                                                                                                                                                                                     |
| `REALTIME_STREAM_REPLAY_LIMIT`              | size     | `'256KB'`     | Size of the last chunks a stream keeps for the subscribers joining late or resuming, unless the stream sets its own `replay.maxSize`, bytes or a size string.                                                                                                                         |
| `REALTIME_STREAM_HIGH_WATER_MARK`           | size     | `'64KB'`      | Size a subscriber of a stream may have waiting to be sent before `ready` of the writer waits, pausing the producer, i.e. the generator of a streaming action, bytes or a size string.                                                                                                 |
| `REALTIME_STREAM_LINGER`                    | duration | `10000`       | How long an ended stream, or a streaming action whose client disconnected, stays resumable, milliseconds or a duration string.                                                                                                                                                        |
| `REALTIME_STREAM_RELAY_FLUSH_INTERVAL`      | duration | `20`          | How long the chunks of a stream are batched for before they are relayed to the other instances, milliseconds or a duration string.                                                                                                                                                    |
| `REALTIME_STREAM_RELAY_MAX_BATCH`           | size     | `'64KB'`      | Size of the chunks relayed to the other instances in one message at most, sent before the flush interval once reached, bytes or a size string.                                                                                                                                        |
| `REALTIME_STREAM_RELAY_HEARTBEAT`           | duration | `5000`        | Time between the messages keeping the relay of the streams between the instances alive, a relayed stream silent for three of them being lost, milliseconds or a duration string.                                                                                                      |
| `REALTIME_STREAM_INPUT_WINDOW`              | size     | `'256KB'`     | Size a client may stream to an action ahead of its handler reading them, given back as the handler reads, bytes or a size string.                                                                                                                                                     |
| `REALTIME_STREAM_INPUT_MAX_SIZE`            | size     | `'10MB'`      | Size a client may stream to an action in all, unless the action sets its own `input.maxSize`, bytes or a size string.                                                                                                                                                                 |
| `REALTIME_SHUTDOWN_GRACE_PERIOD`            | duration | `30000`       | How long a shutting down instance waits for its calls to end, i.e. the answers of an LLM, after moving its clients to the other instances (close code `1012`), milliseconds or a duration string, `0` to end them at once. Never more than 70 % of `app.shutdownTimeout`: raise both. |

### MCP (MCP\_\*)

The MCP server of `@appweaver/mcp` ([mcp.md](./mcp.md)).

| Property                      | Type     | Default             | Description                                                                                                                                           |
| ----------------------------- | -------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MCP_ENABLED`                 | boolean  | `true`              | Enable the MCP endpoint.                                                                                                                              |
| `MCP_ROUTE_PREFIX`            | string   | `'/mcp'`            | Path of the MCP endpoint, at the root (`'/api/mcp'` under the API).                                                                                   |
| `MCP_AUTH`                    | string[] | `['jwt', 'apiKey']` | The authentication strategies of the endpoint.                                                                                                        |
| `MCP_ANONYMOUS_ENABLED`       | boolean  | `false`             | Allow the anonymous clients, which see only the `public` tools.                                                                                       |
| `MCP_DESTRUCTIVE_ENABLED`     | boolean  | `false`             | Expose the destructive tools: the `update` and `delete` resource actions and the `destructive` tools.                                                 |
| `MCP_SERVER_NAME`             | string?  | `app.name`          | The name of the server shown to the agents.                                                                                                           |
| `MCP_INSTRUCTIONS`            | string?  | -                   | Instructions for the agents, i.e. what the application is for.                                                                                        |
| `MCP_MAX_LIMIT`               | integer  | `50`                | The maximum records a query tool returns, unless its resource sets `maxLimit`.                                                                        |
| `MCP_MAX_RESULT_SIZE`         | size     | `'256KB'`           | The maximum size of the result of a tool, bytes or a size string.                                                                                     |
| `MCP_ALLOWED_ORIGINS`         | string[] | `[]`                | Browser origins allowed to call the endpoint (`*` for any); requests without `Origin` always pass.                                                    |
| `MCP_LOG_CALLS`               | boolean  | `true`              | Log every tool call at the info level.                                                                                                                |
| `MCP_CACHE_ENABLED`           | boolean  | `false`             | Cache the results of the read-only tools (the read resource actions, the tools setting `cache`).                                                      |
| `MCP_CACHE_TTL`               | duration | `5000`              | Time-to-live of a cached result, milliseconds or a duration string, unless the tool sets its own.                                                     |
| `MCP_RATE_LIMIT_ENABLED`      | boolean  | `false`             | Limit the tool calls of each authenticated user, counted in the `Memory` provider.                                                                    |
| `MCP_RATE_LIMIT_MAX`          | integer  | `60`                | Maximum tool calls of a user per window.                                                                                                              |
| `MCP_RATE_LIMIT_WINDOW`       | duration | `60000`             | The window, milliseconds or a duration string.                                                                                                        |
| `MCP_OAUTH2_ENABLED`          | boolean  | `false`             | Make the application the OAuth 2.1 authorization server of the MCP clients (discovery, DCR, PKCE).                                                    |
| `MCP_OAUTH2_ROUTE_PREFIX`     | string   | `'/oauth'`          | Path of the authorization, token and registration endpoints.                                                                                          |
| `MCP_OAUTH2_PROVIDERS`        | string[] | `[]`                | The `security.oauth2` providers offered to sign in (`google`, `github`, ...), every enabled one by default.                                           |
| `MCP_OAUTH2_FORMS_ENABLED`    | boolean  | `true`              | Ask for the password of an account to link and the 2FA code, otherwise refuse these users.                                                            |
| `MCP_OAUTH2_PASSWORD_ENABLED` | boolean  | `false`             | Offer the email and password form on the sign-in page, counted with the API logins; needs the forms, and the site key of each bot check of the login. |

### AI (AI\_\*)

The AI models of `@appweaver/ai` ([ai.md](./ai.md)): the endpoints by their names, the default models and the aliases
the code calls the models by. A model reference is `<endpoint>:<model>` (`local:qwen3:8b`), the built-in `mock`
endpoint answering without a server.

| Property                     | Type     | Default  | Description                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------- | -------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI_ENDPOINTS`               | record   | `{}`     | The endpoints by name, each with `preset` (`openai`, `openrouter`, `ollama`, `lmstudio`, `vllm`, `llamacpp`, `litellm`, `groq`, `together`, `fireworks`, `deepseek`, `mistral`, `xai`, `gemini`, `huggingface`, `mock`), `driver`, `baseUrl`, `apiKey`, `headers` (`Name: value`), `capabilities`, `timeout` and `maxRetries`. Each property is also its own variable, `AI_ENDPOINTS_<NAME>_<PROPERTY>` (`AI_ENDPOINTS_OPENROUTER_API_KEY`). |
| `AI_DEFAULT_MODEL`           | string?  | -        | The model of a call naming none, a model reference or an alias.                                                                                                                                                                                                                                                                                                                                                                              |
| `AI_DEFAULT_EMBEDDING_MODEL` | string?  | -        | The embedding model of a call naming none, a model reference or an alias.                                                                                                                                                                                                                                                                                                                                                                    |
| `AI_ALIASES`                 | record   | `{}`     | The names the code calls the models by (`fast`, `smart`, any name without `:`), each a model reference or a list of them tried in turn on a rate limit, a timeout or an unavailable provider (comma-separated in a variable).                                                                                                                                                                                                                |
| `AI_MAX_TOKENS`              | integer? | -        | The maximum output tokens of a call setting none.                                                                                                                                                                                                                                                                                                                                                                                            |
| `AI_TEMPERATURE`             | number?  | -        | The temperature of a call setting none.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `AI_TIMEOUT`                 | duration | `120000` | The timeout of a request to a model, milliseconds or a duration string.                                                                                                                                                                                                                                                                                                                                                                      |
| `AI_MAX_RETRIES`             | integer  | `2`      | Retries of a request failing with a rate limit, a timeout or a server error, unless the endpoint sets its own.                                                                                                                                                                                                                                                                                                                               |
| `AI_MAX_STEPS`               | integer  | `5`      | Maximum model calls of a call with tools, the model being called again with the results of the tools it called.                                                                                                                                                                                                                                                                                                                              |
| `AI_REPAIR_ATTEMPTS`         | integer  | `1`      | Calls repairing an object not matching its schema (`generateObject`), sent the validation errors.                                                                                                                                                                                                                                                                                                                                            |
| `AI_LOG_PROMPTS`             | boolean  | `false`  | Log the prompts and the responses at the `debug` level.                                                                                                                                                                                                                                                                                                                                                                                      |
| `AI_HEALTH_CHECK_ENDPOINTS`  | string[] | `[]`     | The endpoints the `ai` health check checks, by listing their models.                                                                                                                                                                                                                                                                                                                                                                         |
| `AI_QUEUE_CONCURRENCY`       | integer  | `4`      | Jobs of the `ai` queue a worker runs at once.                                                                                                                                                                                                                                                                                                                                                                                                |
| `AI_QUEUE_TIMEOUT`           | duration | `'10m'`  | How long a queued call is waited for, its time in the queue included. A queued stream is given up only after that long without a part.                                                                                                                                                                                                                                                                                                       |
| `AI_STREAM_FLUSH_INTERVAL`   | duration | `50`     | How long the parts of a queued stream are batched for before they are published, milliseconds or a duration string.                                                                                                                                                                                                                                                                                                                          |

### Mailer (MAILER\_\*)

| Property                | Type    | Default       | Description                                                                                                                                                                                                                                                               |
| ----------------------- | ------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAILER_SENDER_NAME`    | string? | -             | Display name of the default sender of the emails, which send from the bare address without one.                                                                                                                                                                           |
| `MAILER_SENDER_ADDRESS` | string? | -             | Address of the default sender of the emails, required by an enabled mailer, which fails to start without it.                                                                                                                                                              |
| `MAILER_PROVIDER`       | string  | `'auto'`      | `auto` (`smtp` with `@appweaver/nodemailer`, otherwise none), `smtp`, `json` (logs the emails, for development and tests), `none`, or a module path. Without a mailer the email features (email verification, password reset, the `email` 2FA method) respond with `501`. |
| `MAILER_SMTP_HOST`      | string  | `'127.0.0.1'` | SMTP server hostname.                                                                                                                                                                                                                                                     |
| `MAILER_SMTP_PORT`      | integer | `587`         | SMTP server port.                                                                                                                                                                                                                                                         |
| `MAILER_SMTP_SECURE`    | boolean | `false`       | Use TLS/SSL for SMTP connections.                                                                                                                                                                                                                                         |
| `MAILER_SMTP_USER`      | string? | -             | SMTP authentication username.                                                                                                                                                                                                                                             |
| `MAILER_SMTP_PASSWORD`  | string? | -             | SMTP authentication password.                                                                                                                                                                                                                                             |

### SMS (SMS\_\*)

The messages are sent through the `sms` queue, see [sms](./sms.md).

| Property                           | Type     | Default                                          | Description                                                                                                                                                                                                                       |
| ---------------------------------- | -------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SMS_SENDER`                       | string?  | -                                                | Default sender of the text messages, a phone number in the E.164 format or an alphanumeric sender ID.                                                                                                                             |
| `SMS_PROVIDER`                     | string   | `'auto'`                                         | `auto` (`twilio` with `@appweaver/twilio`, otherwise none), `twilio`, `json` (logs the messages, for development and tests), `none`, or a module path. Without one the SMS 2FA method and the phone verification are unavailable. |
| `SMS_TWILIO_ACCOUNT_SID`           | string?  | -                                                | Twilio account SID, required by the `twilio` provider.                                                                                                                                                                            |
| `SMS_TWILIO_AUTH_TOKEN`            | string?  | -                                                | Twilio auth token of the account, required by the `twilio` provider.                                                                                                                                                              |
| `SMS_TWILIO_MESSAGING_SERVICE_SID` | string?  | -                                                | SID of the Twilio messaging service sending the messages, needed without an `SMS_SENDER` number.                                                                                                                                  |
| `SMS_TWILIO_API_URL`               | string   | `'https://api.twilio.com'`                       | Base URL of the Twilio REST API.                                                                                                                                                                                                  |
| `SMS_TWILIO_STATUS_URL`            | string   | `'https://status.twilio.com/api/v2/status.json'` | Status page of the Twilio platform read by the health check, down during a major or critical outage.                                                                                                                              |
| `SMS_TWILIO_TIMEOUT`               | duration | `10000`                                          | Timeout of a request to the Twilio API, milliseconds or a duration string.                                                                                                                                                        |

### Payments (PAYMENTS\_\*)

The online payments of `@appweaver/payments`, see [payments](./payments.md): the gateways by their names, each an
account at a payment provider reached by a driver (`stripe` of `@appweaver/stripe`), several usable at once. The name
of a gateway is stored with every record it creates and ends the URL of its webhooks
(`/payments/webhooks/<gateway>`), so it is never renamed once it took a payment.

| Property                         | Type     | Default                | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------- | -------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAYMENTS_GATEWAYS`              | record   | `{}`                   | The gateways by name, each with `driver` (default: the name of the gateway, so a gateway named `stripe` needs none), `secretKey`, `publicKey`, `webhookSecret`, `apiVersion`, `apiUrl`, `countries` (ISO 3166-1 alpha-2 codes whose payments the gateway takes), `currencies` (ISO 4217 codes it takes when no country selects a gateway), `timeout` and `maxRetries`. Each property is also its own variable, `PAYMENTS_GATEWAYS_<NAME>_<PROPERTY>` (`PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY`). The `fake` gateway is built in, outside of production. |
| `PAYMENTS_DEFAULT_GATEWAY`       | string?  | the only gateway       | The gateway of a call naming none whose country and currency select none. Required with several gateways; without any, `fake` outside of production.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `PAYMENTS_CURRENCY`              | string   | `'USD'`                | The currency of a payment setting none, an ISO 4217 code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `PAYMENTS_CURRENCIES`            | string[] | `[]`                   | The currencies a payment may be created in, empty for any. Another one fails with `PAYMENT_CURRENCY_UNSUPPORTED`.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `PAYMENTS_SUCCESS_URL`           | string?  | `APP_HOSTNAME`         | Where the user is sent once a hosted checkout is paid, with the `paymentId` and the `status` of the payment in its query.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `PAYMENTS_CANCEL_URL`            | string?  | `PAYMENTS_SUCCESS_URL` | Where the user is sent when leaving a hosted checkout unpaid.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `PAYMENTS_PENDING_TTL`           | duration | `'1d'`                 | How long a payment may stay unpaid before the reconciliation cancels it, milliseconds or a duration string, `0` to keep it.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `PAYMENTS_RECONCILE_AFTER`       | duration | `'15m'`                | The age from which a payment or a subscription in a state that is not final is read from its gateway again, catching the webhooks never received. `0` turns the reconciliation off.                                                                                                                                                                                                                                                                                                                                                                  |
| `PAYMENTS_EVENT_RETENTION`       | duration | `'90d'`                | How long the delivered events of the payments are kept, `0` to keep them. The failed ones are kept.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PAYMENTS_EVENT_MAX_ATTEMPTS`    | integer  | `5`                    | The attempts of delivering an event to the handlers of `onPaymentEvent`, before it is marked as failed.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `PAYMENTS_TIMEOUT`               | duration | `30000`                | The timeout of a request to a gateway setting none, milliseconds or a duration string.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `PAYMENTS_MAX_RETRIES`           | integer  | `2`                    | The retries of a request failing on the network or with a server error, of a gateway setting none.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `PAYMENTS_QUEUE_CONCURRENCY`     | integer  | `4`                    | Jobs of the `payments` queue a worker runs at once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PAYMENTS_HEALTH_CHECK_GATEWAYS` | string[] | `[]`                   | The gateways the `payments` health check checks, by a request with their credentials.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

#### Webhooks (PAYMENTS_WEBHOOKS\_\*)

| Property                          | Type     | Default | Description                                                                                                                      |
| --------------------------------- | -------- | ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `PAYMENTS_WEBHOOKS_TOLERANCE`     | duration | `'5m'`  | How old the signature of a webhook may be, against the replay of a captured one, milliseconds or a duration string.              |
| `PAYMENTS_WEBHOOKS_BODY_MAX_SIZE` | size     | `'1MB'` | The maximum size of the body of a webhook, bytes or a size string.                                                               |
| `PAYMENTS_WEBHOOKS_REFETCH`       | boolean  | `true`  | Read the object of an event from its gateway before applying it, so the events delivered out of order cannot move a record back. |
| `PAYMENTS_WEBHOOKS_MAX_ATTEMPTS`  | integer  | `5`     | The attempts of processing a received event, before it is marked as failed and waits for `weaver run payments-replay`.           |
| `PAYMENTS_WEBHOOKS_RETENTION`     | duration | `'30d'` | How long the processed events are kept, `0` to keep them. The failed ones are kept.                                              |

#### Routes (PAYMENTS_ROUTES\_\*)

| Property                      | Type     | Default     | Description                                                                                                                                                                                                                                             |
| ----------------------------- | -------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAYMENTS_ROUTES_ENABLED`     | boolean  | `false`     | Register the routes of the payments: the records of the user, saving a payment method, subscribing to a plan, the billing portal, and the capture, cancellation and refund of the admin roles. The webhook and return routes are registered without it. |
| `PAYMENTS_ROUTES_ADMIN_ROLES` | string[] | `['Admin']` | The roles reading the payment records of every user, and capturing, canceling and refunding the payments.                                                                                                                                               |

#### Subscriptions (PAYMENTS_SUBSCRIPTIONS\_\*)

| Property                              | Type     | Default | Description                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------- | -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAYMENTS_SUBSCRIPTIONS_ENABLED`      | boolean  | `true`  | Enable the recurring payments. `false` for one-time payments only: the `PaymentPlan`, `PaymentSubscription` and `PaymentInvoice` models get no tables, the `SubscriptionsService` fails with `PAYMENT_SUBSCRIPTIONS_DISABLED`, the routes of the subscriptions are not registered and the webhook events of the subscriptions and invoices are ignored. |
| `PAYMENTS_SUBSCRIPTIONS_GRACE_PERIOD` | duration | `'3d'`  | How long a subscription whose renewal failed still counts as active for `isActive`, while the gateway retries the payment.                                                                                                                                                                                                                              |
| `PAYMENTS_SUBSCRIPTIONS_PRORATE`      | boolean  | `true`  | Charge or credit the difference of a plan change for the rest of the period.                                                                                                                                                                                                                                                                            |

#### Emails (PAYMENTS_EMAILS\_\*)

Sent to the customer of the payment with a mailer, from the templates and the translations of the module, each
replaced by the one of the application with the same name.

| Property                                | Type    | Default | Description                                                                                                            |
| --------------------------------------- | ------- | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| `PAYMENTS_EMAILS_ENABLED`               | boolean | `true`  | Send the emails of the payments. Nothing is sent without a mailer or an email address of the customer.                 |
| `PAYMENTS_EMAILS_RECEIPT`               | boolean | `true`  | Send the receipt of a paid payment (`emails/payment-receipt`).                                                         |
| `PAYMENTS_EMAILS_FAILED`                | boolean | `true`  | Tell the customer a payment failed (`emails/payment-failed`).                                                          |
| `PAYMENTS_EMAILS_REFUNDED`              | boolean | `true`  | Confirm a refund (`emails/payment-refunded`).                                                                          |
| `PAYMENTS_EMAILS_ACTION_REQUIRED`       | boolean | `true`  | Ask the customer to confirm a renewal their bank holds, i.e. one needing 3D Secure (`emails/payment-action-required`). |
| `PAYMENTS_EMAILS_SUBSCRIPTION_CANCELED` | boolean | `true`  | Confirm a canceled subscription (`emails/subscription-canceled`).                                                      |
| `PAYMENTS_EMAILS_TRIAL_ENDING`          | boolean | `true`  | Tell the customer the trial of a subscription ends soon (`emails/subscription-trial-ending`).                          |

### Blockchain (BLOCKCHAIN\_\*)

The blockchain networks, wallets and contracts of `@appweaver/blockchain`, see [blockchain](./blockchain.md): the
networks by their names, each a chain reached through its RPC nodes by a driver (`ethereum` of `@appweaver/ethereum`
for every EVM chain). The name of a network is stored with every record, so it is never renamed once it was used.

| Property                           | Type     | Default          | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------- | -------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BLOCKCHAIN_NETWORKS`              | record   | `{}`             | The networks by name, each with `driver` (default `ethereum`), `chain` (the chain as its driver names it, i.e. `mainnet`, `sepolia`, `polygon`, `arbitrum`, `optimism`, `base`, `bsc`; default: the name of the network), `chainId` (of a chain the driver does not know, with its `rpcUrls`), `rpcUrls` (a secret; default: the public nodes of the chain, which are rate limited), `currency`, `decimals`, `confirmations`, `pollingInterval`, `timeout`, `maxRetries` and `explorerUrl`. Each property is also its own variable, `BLOCKCHAIN_NETWORKS_<NAME>_<PROPERTY>` (`BLOCKCHAIN_NETWORKS_MAINNET_RPC_URLS`). The `mock` network is built in, outside of production. |
| `BLOCKCHAIN_DEFAULT_NETWORK`       | string?  | the only network | The network of a call naming none. Required with several networks; without any, `mock` outside of production.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `BLOCKCHAIN_WALLETS`               | record   | `{}`             | The wallets the application signs and sends with, by name, each with one of `privateKey`, `mnemonic` (with `accountIndex`, default `0`) and `signer` (the name of a signer of `registerWalletSigner`), and `maxAmount` (the most of the native currency a transaction may send, in whole units, i.e. `0.5`). The keys are secrets, set in the environment: `BLOCKCHAIN_WALLETS_<NAME>_<PROPERTY>` (`BLOCKCHAIN_WALLETS_TREASURY_PRIVATE_KEY`). The `mock` wallet is built in, outside of production.                                                                                                                                                                         |
| `BLOCKCHAIN_DEFAULT_WALLET`        | string?  | the only wallet  | The wallet of a call naming none. Required with several wallets; without any, `mock` outside of production.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `BLOCKCHAIN_CONTRACTS`             | record   | `{}`             | The contracts by name, each with `abi` (`erc20`, `erc721`, `erc1155`, `erc4626` of the `ethereum` driver, or the path of a JSON file with the ABI array or a build artifact holding it in `abi`), `address` (on every network) and `addresses` (per network, `<network>:<address>` strings). Each property is also its own variable (`BLOCKCHAIN_CONTRACTS_USDC_ADDRESS`).                                                                                                                                                                                                                                                                                                   |
| `BLOCKCHAIN_CONFIRMATIONS`         | integer  | `3`              | The blocks mined on top of the block of a transaction or an event before it counts as final, against the reorganizations of a chain, of a network setting none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `BLOCKCHAIN_POLLING_INTERVAL`      | duration | `'4s'`           | How often `waitForTransaction` looks for a new block, milliseconds or a duration string.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `BLOCKCHAIN_WAIT_TIMEOUT`          | duration | `'5m'`           | How long `waitForTransaction` waits before it fails with `BLOCKCHAIN_TRANSACTION_TIMEOUT`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `BLOCKCHAIN_TIMEOUT`               | duration | `30000`          | The timeout of a request to a node, of a network setting none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `BLOCKCHAIN_MAX_RETRIES`           | integer  | `2`              | The retries of a request failing on the network or with a server error, before the next RPC URL is tried.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `BLOCKCHAIN_QUEUE_CONCURRENCY`     | integer  | `4`              | Jobs of the `blockchain` queue a worker runs at once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `BLOCKCHAIN_HEALTH_CHECK_NETWORKS` | string[] | `[]`             | The networks the `blockchain` health check checks, by a request to their nodes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

#### Transactions (BLOCKCHAIN_TRANSACTIONS\_\*)

The transactions the application sends, stored and followed with `@appweaver/data`.

| Property                                     | Type     | Default | Description                                                                                                                                                                                                                           |
| -------------------------------------------- | -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BLOCKCHAIN_TRANSACTIONS_ENABLED`            | boolean  | `true`  | Store the sent transactions as `BlockchainTransaction` records and follow them until they are final, telling the handlers of `onBlockchainTransaction`. `false`: the model gets no table, the transactions are sent without a record. |
| `BLOCKCHAIN_TRANSACTIONS_MONITOR_INTERVAL`   | duration | `'15s'` | How often the stored transactions that are not final are read from their network again.                                                                                                                                               |
| `BLOCKCHAIN_TRANSACTIONS_DROP_AFTER`         | duration | `'1h'`  | How long after it was sent a transaction no node knows, whose nonce another one took, is marked as `dropped`.                                                                                                                         |
| `BLOCKCHAIN_TRANSACTIONS_EVENT_MAX_ATTEMPTS` | integer  | `5`     | The attempts of delivering a final transaction to the handlers of `onBlockchainTransaction`.                                                                                                                                          |
| `BLOCKCHAIN_TRANSACTIONS_RETENTION`          | duration | `0`     | How long the final transactions are kept, `0` to keep them.                                                                                                                                                                           |

#### Events (BLOCKCHAIN_EVENTS\_\*)

The contract events of the listeners of `onContractEvent`, with `@appweaver/data`.

| Property                             | Type     | Default | Description                                                                                                                                                                                          |
| ------------------------------------ | -------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BLOCKCHAIN_EVENTS_ENABLED`          | boolean  | `true`  | Read the events of the listeners, stored as `BlockchainEvent` records with the `BlockchainCursor` of every listener. `false`: the models get no tables, and a registered listener fails the startup. |
| `BLOCKCHAIN_EVENTS_POLLING_INTERVAL` | duration | `'15s'` | How often the new blocks are read for the events of the listeners.                                                                                                                                   |
| `BLOCKCHAIN_EVENTS_BLOCK_RANGE`      | integer  | `1000`  | The most blocks a request reads the events of, as the nodes limit the range of a query. Lower it for a provider with a smaller limit.                                                                |
| `BLOCKCHAIN_EVENTS_MAX_ATTEMPTS`     | integer  | `5`     | The attempts of handling an event, before it is marked as failed.                                                                                                                                    |
| `BLOCKCHAIN_EVENTS_RETENTION`        | duration | `'30d'` | How long the processed events are kept, `0` to keep them. The failed ones are kept.                                                                                                                  |

#### Wallet sign-in (BLOCKCHAIN_AUTH\_\*)

The sign-in with a wallet (Sign-In with Ethereum, EIP-4361), with `@appweaver/web`, see
[blockchain](./blockchain.md#wallet-sign-in).

| Property                               | Type     | Default                       | Description                                                                                                                                                                                                                                            |
| -------------------------------------- | -------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BLOCKCHAIN_AUTH_ENABLED`              | boolean  | `false`                       | Register the routes of the wallet sign-in under `<security.routePrefix>/wallet`, and keep the `ConnectedAccount` table the wallets of the users are stored in (run `weaver generate` and a migration after enabling it).                               |
| `BLOCKCHAIN_AUTH_NETWORKS`             | string[] | `[]`                          | The networks a wallet may sign in on, the chain ID of a message being the one of one of them. Empty: the default network.                                                                                                                              |
| `BLOCKCHAIN_AUTH_ORIGINS`              | string[] | `[]`                          | The origins of the websites the users sign in on, i.e. `https://app.example.com`: a message must be signed for the host of one of them, with a URI of that origin, and a request of a browser must come from one. Empty: the origin of `APP_HOSTNAME`. |
| `BLOCKCHAIN_AUTH_STATEMENT`            | string   | `'Sign in with your wallet.'` | The statement of a sign-in message, shown to the user by the wallet: the challenge route writes it, and a message with another one is refused.                                                                                                         |
| `BLOCKCHAIN_AUTH_NONCE_TTL`            | duration | `'5m'`                        | How long a nonce may be signed and used for.                                                                                                                                                                                                           |
| `BLOCKCHAIN_AUTH_REGISTRATION_ENABLED` | boolean  | `false`                       | Register a user for a wallet linked to none, with a placeholder email address. Off, only the wallets linked to a user sign in.                                                                                                                         |
| `BLOCKCHAIN_AUTH_EMAIL_DOMAIN`         | string   | `'wallet.invalid'`            | The domain of the placeholder email address of a user registered by a wallet, `<address>@<domain>`. It must receive no mail.                                                                                                                           |
| `BLOCKCHAIN_AUTH_CONTRACT_WALLETS`     | boolean  | `true`                        | Accept the signatures of the smart contract wallets (ERC-1271, ERC-6492), verified by a call to the network of the message.                                                                                                                            |

### Messaging (MESSAGING\_\*)

The received and sent messages of `@appweaver/messaging`, see [messaging](./messaging.md): the channels by their
names, each a mailbox, a phone number or a messenger account reached by a driver (`imap` of `@appweaver/imap`,
`twilio` of `@appweaver/twilio`, the built-in `email` and `sms` sending through the [mailer](#mailer-mailer_) and the
[SMS sender](#sms-sms_), or a custom one). The name of a channel is stored with every message, so it is never renamed
once it was used. The `email` and `sms` channels need no entry here.

| Property                           | Type     | Default   | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------- | -------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MESSAGING_CHANNELS`               | record   | `{}`      | The channels by name, each with `driver` (default: the name of the channel), `host`, `port` and `secure` (default `true`) of its server, `username`, `password` and `token` (an access token, where the provider asks for OAuth2) of its account, `webhookSecret` (what its webhook is signed with), `address` (the address or number it receives on and sends from), `mailbox` (default `INBOX`), `receive` (`auto`, `watch`, `poll`, `webhook`, `none`; default `auto`, the fastest way of the driver), `startFrom` (`now`, `unseen`, `beginning`; default `now`, `beginning` for the `memory` driver), `afterReceive` (`none`, `seen`, `delete`, `move:<mailbox>`; default `none`), `storeSent` (store the messages it sends as `OutboundMessage` records; default `false`), `sentHistoryRetention` and `sentHistoryMaxMessages` (how long and how many of them are kept; default `messaging.sentHistory`), `timeout` and `options` (of the driver). The password, the token and the webhook secret are secrets, set in the environment. Each property is also its own variable (`MESSAGING_CHANNELS_INBOX_HOST`), and each option of the driver one more (`MESSAGING_CHANNELS_INBOX_OPTIONS_TLS_REJECT_UNAUTHORIZED`). The name of a channel has at most 64 characters. |
| `MESSAGING_RECEIVE_ENABLED`        | boolean  | `true`    | Watch and poll the channels in this instance. `false` in the instances that only handle the queued messages or serve the API.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `MESSAGING_QUEUE_CONCURRENCY`      | integer  | `4`       | Jobs of the `messaging` queue (the listeners) and of the `messaging-send` queue (the sent messages) a worker runs at once, each.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `MESSAGING_POLLING_INTERVAL`       | duration | `'1m'`    | How often the polled channels are read, the watched ones too in case their connection missed a message, and the unfinished deliveries handed out again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `MESSAGING_BATCH_SIZE`             | integer  | `50`      | The most messages read of a channel at once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `MESSAGING_STORED_BODY_MAX_LENGTH` | integer  | `1000000` | The most characters of the text and of the HTML of a message that are stored, the rest cut off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `MESSAGING_TIMEOUT`                | duration | `30000`   | The timeout of a connection or a request to a provider, of a channel setting none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `MESSAGING_HEALTH_CHECK_CHANNELS`  | string[] | `[]`      | The channels the `messaging` health check checks, by a connection or a request to their providers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

#### Inbox (MESSAGING_INBOX\_\*)

The stored messages, with `@appweaver/data`.

| Property                       | Type     | Default  | Description                                                                                                                                                                                                                             |
| ------------------------------ | -------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MESSAGING_INBOX_ENABLED`      | boolean  | `true`   | Store the messages of the listeners as `InboundMessage` records with an `InboundMessageDelivery` per listener and the `MessageCursor` of every channel. `false`: the models get no tables, and a registered listener fails the startup. |
| `MESSAGING_INBOX_DELIVERY`     | enum     | `'auto'` | How the handler of a listener setting none runs: `queue` (a job of the `messaging` queue), `direct` (in the process that received the message, one message of a listener at a time), `auto` (the queue when the application has one).   |
| `MESSAGING_INBOX_MAX_ATTEMPTS` | integer  | `5`      | The attempts of handling a message, of a listener setting none, before its delivery is marked as failed.                                                                                                                                |
| `MESSAGING_INBOX_RETENTION`    | duration | `'30d'`  | How long the processed messages are kept, `0` to keep them. The failed ones are kept.                                                                                                                                                   |

#### Sent history (MESSAGING_SENT_HISTORY\_\*)

The stored sent messages of the channels with `storeSent`, with `@appweaver/data`.

| Property                              | Type     | Default | Description                                                                                                                                                                                                                           |
| ------------------------------------- | -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MESSAGING_SENT_HISTORY_ENABLED`      | boolean  | `false` | Give the `OutboundMessage` model its table, for the channels storing their sent messages (`storeSent`), so run `weaver generate` and a migration after turning it on. `false`: the model gets no table and no sent message is stored. |
| `MESSAGING_SENT_HISTORY_RETENTION`    | duration | `'30d'` | How long the stored sent messages are kept, `0` to keep them. A channel overrides it with its `sentHistoryRetention`.                                                                                                                 |
| `MESSAGING_SENT_HISTORY_MAX_MESSAGES` | integer  | `0`     | The most stored sent messages kept of every channel, the oldest deleted first, `0` for any number. A channel overrides it with its `sentHistoryMaxMessages`.                                                                          |

#### Webhooks (MESSAGING_WEBHOOKS\_\*)

The webhooks the providers post the messages to, with `@appweaver/web`: `/messaging/webhooks/<channel>`.

| Property                           | Type    | Default        | Description                                                                                                       |
| ---------------------------------- | ------- | -------------- | ----------------------------------------------------------------------------------------------------------------- |
| `MESSAGING_WEBHOOKS_PUBLIC_URL`    | string? | `APP_HOSTNAME` | The public URL of the application as the providers reach it, which the signature of a webhook is checked against. |
| `MESSAGING_WEBHOOKS_BODY_MAX_SIZE` | size    | `'1MB'`        | The largest body of a webhook request.                                                                            |

### Telemetry (TELEMETRY\_\*)

The OpenTelemetry instrumentation of the framework, and the SDK of `@appweaver/opentelemetry` exporting it, see
[telemetry](./telemetry.md). The keys of the first table belong to the framework, the others to the module.

| Property                                | Type     | Default      | Description                                                                                                                          |
| --------------------------------------- | -------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `TELEMETRY_ENABLED`                     | boolean  | `true`       | Enable the instrumentation, the log correlation and the SDK. Nothing is recorded until an SDK is registered.                         |
| `TELEMETRY_LOG_CORRELATION`             | boolean  | `true`       | Add the `trace_id`, `span_id` and `trace_flags` of the active span to every log record.                                              |
| `TELEMETRY_CLIENT_TRACE_CONTEXT`        | enum     | `'continue'` | What the `traceparent` of a client request or realtime action does: `continue` its trace, `link` a new trace to it, or `ignore` it.  |
| `TELEMETRY_INSTRUMENTATIONS_HTTP`       | boolean  | `true`       | Trace and measure the requests of the HTTP server.                                                                                   |
| `TELEMETRY_INSTRUMENTATIONS_DATABASE`   | boolean  | `true`       | Trace and measure the database operations.                                                                                           |
| `TELEMETRY_INSTRUMENTATIONS_QUEUE`      | boolean  | `true`       | Trace and measure the queue jobs, carrying the trace from the sender to the worker.                                                  |
| `TELEMETRY_INSTRUMENTATIONS_SCHEDULER`  | boolean  | `true`       | Trace and measure the runs of the scheduled jobs.                                                                                    |
| `TELEMETRY_INSTRUMENTATIONS_MAILER`     | boolean  | `true`       | Trace the emails the mailer sends.                                                                                                   |
| `TELEMETRY_INSTRUMENTATIONS_SMS`        | boolean  | `true`       | Trace the text messages the SMS sender sends.                                                                                        |
| `TELEMETRY_INSTRUMENTATIONS_CACHE`      | boolean  | `true`       | Count the cache hits and misses.                                                                                                     |
| `TELEMETRY_INSTRUMENTATIONS_TASK`       | boolean  | `true`       | Trace the tasks of `weaver run`.                                                                                                     |
| `TELEMETRY_INSTRUMENTATIONS_REALTIME`   | boolean  | `true`       | Trace the realtime actions and streams, and measure the realtime connections, events and streams. (realtime)                         |
| `TELEMETRY_INSTRUMENTATIONS_AI`         | boolean  | `true`       | Trace and measure the calls of the AI models, their tokens and the tool calls. (ai)                                                  |
| `TELEMETRY_INSTRUMENTATIONS_MCP`        | boolean  | `true`       | Trace and measure the calls of the MCP server. (mcp)                                                                                 |
| `TELEMETRY_INSTRUMENTATIONS_AUDIT`      | boolean  | `true`       | Count the audit log entries written and dropped. (audit)                                                                             |
| `TELEMETRY_INSTRUMENTATIONS_PAYMENTS`   | boolean  | `true`       | Trace and measure the requests to the payment gateways, and count the webhook events and the events of the payments. (payments)      |
| `TELEMETRY_INSTRUMENTATIONS_BLOCKCHAIN` | boolean  | `true`       | Trace and measure the calls of the blockchain networks, and count the sent transactions and the contract events. (blockchain)        |
| `TELEMETRY_INSTRUMENTATIONS_MESSAGING`  | boolean  | `true`       | Trace and measure the calls of the messaging channels and the handling of the received messages, and count the messages. (messaging) |
| `TELEMETRY_INSTRUMENTATIONS_PROCESS`    | boolean  | `true`       | Measure the process: its CPU and memory, the event loop and the V8 heap.                                                             |
| `TELEMETRY_HTTP_IGNORE_PATHS`           | string[] | `[]`         | URL paths left out of the traces and the metrics: an exact path, or a prefix ending with `*` (`/public/*`). (web)                    |
| `TELEMETRY_HTTP_HEALTH_CHECK`           | boolean  | `false`      | Trace and measure the requests of the health check routes. (web)                                                                     |

With `@appweaver/opentelemetry`:

| Property                           | Type     | Default           | Description                                                                                                                                         |
| ---------------------------------- | -------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TELEMETRY_SERVICE_NAME`           | string?  | `APP_NAME`        | Name of the service in the telemetry. The `OTEL_SERVICE_NAME` environment variable is used before `APP_NAME`.                                       |
| `TELEMETRY_SERVICE_VERSION`        | string?  | `APP_VERSION`     | Version of the service in the telemetry.                                                                                                            |
| `TELEMETRY_RESOURCE_ATTRIBUTES`    | string[] | `[]`              | Resource attributes as `name=value` entries, added to the ones of `OTEL_RESOURCE_ATTRIBUTES`.                                                       |
| `TELEMETRY_EXPORTER`               | enum?    | `'otlp'`          | `otlp`, `console` (prints the telemetry) or `none`. `'none'` in the `test` environment.                                                             |
| `TELEMETRY_ENDPOINT`               | string?  | -                 | Base URL of the OTLP endpoint, the signal paths (`/v1/traces`, ...) are appended. Else `OTEL_EXPORTER_OTLP_ENDPOINT`, else `http://localhost:4318`. |
| `TELEMETRY_HEADERS`                | string[] | `[]`              | Headers of the OTLP requests as `name=value` entries, i.e. the API key of the backend. Hidden by `weaver config print`.                             |
| `TELEMETRY_PROTOCOL`               | enum     | `'http/protobuf'` | Encoding of the OTLP requests: `http/protobuf` or `http/json`.                                                                                      |
| `TELEMETRY_TIMEOUT`                | duration | `10000`           | Timeout of an export request, milliseconds or a duration string.                                                                                    |
| `TELEMETRY_TRACES_ENABLED`         | boolean  | `true`            | Record and export the traces.                                                                                                                       |
| `TELEMETRY_TRACES_SAMPLE_RATIO`    | number   | `1`               | Ratio of the traces recorded, `0` to `1`. A trace continued from another service follows the decision of that service.                              |
| `TELEMETRY_TRACES_ENDPOINT`        | string?  | -                 | Full URL of the OTLP traces endpoint, overriding `TELEMETRY_ENDPOINT`.                                                                              |
| `TELEMETRY_METRICS_ENABLED`        | boolean  | `true`            | Record and export the metrics.                                                                                                                      |
| `TELEMETRY_METRICS_INTERVAL`       | duration | `60000`           | Interval between two exports of the metrics, milliseconds or a duration string.                                                                     |
| `TELEMETRY_METRICS_ENDPOINT`       | string?  | -                 | Full URL of the OTLP metrics endpoint, overriding `TELEMETRY_ENDPOINT`.                                                                             |
| `TELEMETRY_LOGS_ENABLED`           | boolean  | `false`           | Export the log records of the application loggers over OTLP, besides the console and the log file.                                                  |
| `TELEMETRY_LOGS_LEVEL`             | enum     | `'info'`          | Lowest level of the exported log records, which never lowers `LOG_LEVEL`.                                                                           |
| `TELEMETRY_LOGS_ENDPOINT`          | string?  | -                 | Full URL of the OTLP logs endpoint, overriding `TELEMETRY_ENDPOINT`.                                                                                |
| `TELEMETRY_INSTRUMENTATIONS_FETCH` | boolean  | `true`            | Trace the outbound `fetch` requests, sending the trace context to the services they call. Node.js only.                                             |

### Template (TEMPLATE\_\*)

| Property                        | Type    | Default         | Description                                                                                                 |
| ------------------------------- | ------- | --------------- | ----------------------------------------------------------------------------------------------------------- |
| `TEMPLATE_PATH`                 | string  | `'./templates'` | Directory of the template files (emails, pages, exports), see [templates](./templates.md).                  |
| `TEMPLATE_CACHE`                | boolean | `true`          | Keep the loaded templates in memory. Disable it to reload the changed files on every render.                |
| `TEMPLATE_PREVIEW_ENABLED`      | boolean | `false`         | Enable the route previewing a template rendered with the data of its query parameters.                      |
| `TEMPLATE_PREVIEW_AUTH`         | boolean | `false`         | Require authentication for the template preview route.                                                      |
| `TEMPLATE_PREVIEW_ROUTE_PREFIX` | string  | `'/templates'`  | URL prefix for the template preview route.                                                                  |
| `TEMPLATE_PROVIDER`             | string  | `'auto'`        | `auto` (`handlebars` with `@appweaver/handlebars`, otherwise none), `handlebars`, `none`, or a module path. |

### Locale (LOCALE\_\*)

| Property         | Type   | Default       | Description                                                                        |
| ---------------- | ------ | ------------- | ---------------------------------------------------------------------------------- |
| `LOCALE_DEFAULT` | string | `'en'`        | The locale used when none is given to a translation or a template render.          |
| `LOCALE_PATH`    | string | `'./locales'` | Directory of the translation files, a nested JSON file per locale, i.e. `de.json`. |

### System (SYSTEM\_\*)

| Property                        | Type    | Default               | Description                                       |
| ------------------------------- | ------- | --------------------- | ------------------------------------------------- |
| `SYSTEM_ADMIN_INITIAL_EMAIL`    | string  | `'admin@example.com'` | Initial admin account email created on first run. |
| `SYSTEM_ADMIN_INITIAL_PASSWORD` | string? | -                     | Initial admin account password.                   |

---

## Configuration files summary

| File                    | Purpose                                                                         |
| ----------------------- | ------------------------------------------------------------------------------- |
| `appweaver.json`        | Global configuration (`config`) and the overrides of each env (`environments`)  |
| `appweaver.{env}.json`  | Optional environment-specific overrides, loaded over the `environments` section |
| `appweaver[.{env}].yml` | The same files in YAML (or `.yaml`), each one instead of its JSON file          |
| `appweaver.schema.json` | The JSON Schema of the enabled modules' sections, from `weaver generate`        |
| `.env`                  | Environment variables (all environments)                                        |
| `.env.{env}`            | Environment-specific env variable overrides                                     |

## Environment values

`test`, `local`, `dev`, `staging`, `qa`, `prod` or any custom value like `preStaging` or `prod-us-east`
