# Modules

Every part of an Appweaver application is a module: a manifest declared with `defineModule` of `@appweaver/common`,
naming the contracts it declares, the providers (drivers) implementing them, its services, models, routes and startup
code. The framework uses the same format for itself, so an application or an npm package can do everything a
first-party module does.

## First-party modules

| Module                     | Enabled                           | Brings                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@appweaver/core`          | Always                            | The contracts and the in-process drivers: `memory`, `node` events, `memory` pub/sub, `local` storage, `memory` queue, `memory` session store, `json` mailer, `json` SMS sender, `memory` time series                                                                                                                                                                                                                                                                                                                                                                                                 |
| `@appweaver/data`          | Installed                         | The `prisma` database, the resources, `FileService`, the `database` security and session stores, the `database` and `timescale` time series                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `@appweaver/web`           | Installed (requires `data`)       | The Fastify server (`HttpServer`), authentication, account, 2FA (`TwoFactorService`) and OAuth2 services                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `@appweaver/redis`         | Installed                         | The `redis` memory, also the store of the cache, the rate limit and the refresh token sessions, and the `redis` pub/sub                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `@appweaver/bullmq`        | Installed (requires `redis`)      | The `bullmq` queue                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `@appweaver/cron`          | Installed                         | The `cron` scheduler                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `@appweaver/nodemailer`    | Installed                         | The `smtp` mailer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `@appweaver/twilio`        | Installed                         | The `twilio` SMS sender (`SmsSender`) and the `twilio` messaging channel driver (`MessageChannel`) receiving and sending the SMS, WhatsApp and Messenger messages of a Twilio sender, with the official `twilio` SDK                                                                                                                                                                                                                                                                                                                                                         |
| `@appweaver/realtime`      | Installed (requires `web`)        | The realtime connections (`RealtimeGateway`) over WebSocket and SSE: channels, resource events and actions, see [realtime](./realtime.md)                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `@appweaver/ai`            | Installed                         | `AiService` calling the AI models of the endpoints of the `ai` config, the tools, the built-in `mock` driver, see [ai](./ai.md)                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `@appweaver/openai`        | Installed (requires `ai`)         | The `openai` AI driver (`AiDriver`), for OpenAI and every OpenAI-compatible server (Ollama, OpenRouter, vLLM, ...), with the `openai` SDK                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `@appweaver/mcp`           | Installed (requires `web`)        | The MCP server of the AI agents: the resource actions of the `mcp` route config and `createMcpTool`, see [mcp](./mcp.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `@appweaver/opentelemetry` | Installed                         | The OpenTelemetry SDK (`TelemetryService`) exporting the traces, metrics and logs over OTLP, see [telemetry](./telemetry.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `@appweaver/payments`      | Installed (requires `data`)       | `PaymentsService` and `SubscriptionsService`: one-time and recurring payments on the gateways of the `payments` config, several at once, their webhooks, events and emails, the built-in `fake` gateway, see [payments](./payments.md)                                                                                                                                                                                                                                                                                                                                       |
| `@appweaver/stripe`        | Installed (requires `payments`)   | The `stripe` payment gateway driver (`PaymentGateway`), with the official `stripe` SDK                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `@appweaver/blockchain`    | Installed                         | `BlockchainService`: balances, transfers, smart contract calls and events, signatures on the networks of the `blockchain` config, the built-in `mock` network; with `data` the tracked transactions and the event listeners, with `web` the wallet sign-in, see [blockchain](./blockchain.md)                                                                                                                                                                                                                                                                                |
| `@appweaver/ethereum`      | Installed (requires `blockchain`) | The `ethereum` blockchain driver (`BlockchainDriver`), for Ethereum and every EVM chain, with `viem`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `@appweaver/messaging`     | Installed                         | `MessagingService` and `onMessage`: the received emails and messages of the channels of the `messaging` config, read on demand, `send`, `sendBulk` and `sendAndWait` sending on any channel through the queue (messengers, and emails and text messages by the built-in `email` and `sms` channels), the built-in `memory` channel; with `data` the stored inbox handing the new messages to the listeners by the queue or directly and the stored sent messages of the channels with `storeSent`, with `web` the webhooks of the providers, see [messaging](./messaging.md) |
| `@appweaver/imap`          | Installed (requires `messaging`)  | The `imap` messaging channel driver (`MessageChannel`): a mailbox of an email account, with `imapflow` and IDLE                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `@appweaver/handlebars`    | Installed                         | The `handlebars` template engine                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `@appweaver/sharp`         | Installed                         | The `sharp` image processor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `@appweaver/ffmpeg`        | Installed                         | The `ffmpeg` audio and video processors (`AudioProcessor`, `VideoProcessor`), running the `ffmpeg` and `ffprobe` binaries of the machine, see [storage](./storage.md#audio-processing)                                                                                                                                                                                                                                                                                                                                                                                       |
| `@appweaver/s3`            | Installed                         | The `s3` storage (`Storage`) keeping the files in a bucket of AWS S3 or an S3-compatible service (Cloudflare R2, SeaweedFS, ...), for an application on several servers, see [storage](./storage.md#s3-storage)                                                                                                                                                                                                                                                                                                                                                                  |

Every first-party module but core is a package of its own, enabled like any [package module](#package-modules): by
being a dependency of the application's `package.json`. A driver package carries the library it wraps as a dependency,
so `npm install @appweaver/redis` moves the memory, the cache, the rate limit and the refresh token sessions to Redis
without any config, and installing `ioredis` alone enables nothing. The scaffold modules of `weaver module add`
(`data`, `web`, `redis`,
`queue`, `mailer`, `sms`, `s3`, `payments`, `blockchain`, `messaging`,
...) install these packages along with their config and files.

## Discovery

The enabled modules come from:

| Source         | Found                                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Core           | `@appweaver/core`, always                                                                                                                                                                  |
| Packages       | The `dependencies` and `optionalDependencies` of the project's `package.json` whose own `package.json` has `"appweaver": { "module": "./dist/module.js" }`, and the modules they `require` |
| Local modules  | Every manifest matching `APP_MODULES_PATTERN` (`app.modulesPattern`, default `<srcPath>/modules/*/module.ts`), without any config                                                          |
| Explicit paths | `APP_MODULES` (`app.modules`), manifest paths relative to the project root, i.e. `../shared/dist/module.js`                                                                                |

- `APP_MODULES_DISABLED` (`app.modulesDisabled`) leaves modules out by name, i.e. `["@appweaver/web"]` for a worker or
  a scheduled job runner without a server, which can also leave the package out of its dependencies.
- The local pattern resolves against the build output on Node (`./dist/src/modules/*/module.js`) and against the
  sources with Bun and in `weaver generate`. An empty pattern turns the scan off.
- Every module comes after the modules it `requires`, otherwise in the order above.
- The startup fails with a `ModuleError` for a file not exporting a manifest or modules requiring each other
  (`MODULE_INVALID`), two modules of one name (`MODULE_DUPLICATE`), a required module that is not enabled
  (`MODULE_MISSING`), or a `framework` range the version of `@appweaver/core` does not satisfy (`MODULE_INCOMPATIBLE`).

`isModuleEnabled(modules, name)` and `loadModuleParts(modules, part)` of `@appweaver/core` take the result of
`discoverModules`, for tooling that loads the modules itself.

## Load order

`createApp()` loads the enabled modules in this order:

1. The providers selected for every declared contract, then the `services` of every module whose `requires` are all
   provided.
2. The `setup` of every module, in the module order. `@appweaver/data` loads the resources of the application, then
   the `resources` of the modules. `@appweaver/web` loads the resource routes of the application
   (`RESOURCE_ROUTES_PATTERN`), then the `web` part of every module.
3. The `main` part of every module.
4. The application files (`APP_SCAN_FILES_PATTERN`).

The server of `@appweaver/web` is created by its `HttpServer` service once everything is loaded, and listens when the
application starts. The resources and the routes of the application and the modules are all loaded before the `main`
parts and the application files.

A provider or a service of a module is defined with the `default` mode of `define`: it keeps a definition the
application made before `createApp`, and a later `define` of the application replaces it in the `ignore` (default),
`override` and `fail` modes (`define(MyService, ModuleService)` in an application file), while `append` adds a
definition beside it, which `inject` does not return.

## Provider selection

Each contract a module declares has a config key (`storage.provider`, ...), which takes `auto` (the default), `none`, a
provider name or a module path (see [providers](./configuration.md#providers)):

- `auto` selects the providers whose `auto` is `true` (the default), or when there is none, the one whose `auto` is
  `'fallback'` (the in-process drivers of core). A provider with `auto: false` is selected only by its name (the `json`
  mailer, the `memory` security store). Two candidates fail with `MODULE_PROVIDER_AMBIGUOUS`.
- `none` defines nothing for the contract, and no service requiring it.
- A name selects the provider of that name of any enabled module, `MODULE_PROVIDER_MISSING` when none has it.
- A value with `.`, `/` or `@` is a module path, loaded with `loadProvider` (`@/infra/my-storage`).

The selected provider is defined under its contract, so `inject(Storage)` returns it. `selectedProvider(Storage)`
returns its name.

## Manifest

```ts
// module.ts
import { defineModule } from '@appweaver/common';

export default defineModule({ name: 'appweaver-newsletter' /* ... */ });
```

| Field            | Type                                     | Purpose                                                                                                                                              |
| ---------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`           | `string`                                 | The name, the package name for a package module                                                                                                      |
| `framework`      | `string`                                 | The supported Appweaver version range, i.e. `^2.0.0`, checked at startup                                                                             |
| `requires`       | `string[]`                               | The modules that must be enabled with it (`@appweaver/bullmq` requires `@appweaver/redis`)                                                           |
| `config`         | `object[]`                               | Its config sections, defined with `defineConfig`, validated at start and listed in `appweaver.schema.json` (a driver's validated only when selected) |
| `configDefaults` | `object`                                 | Defaults of config keys of any section, shaped like the `config` of `appweaver.json` (see below)                                                     |
| `loggers`        | `string[]`                               | The names of the loggers it creates with `createLogger`, suggested as the keys of `log.levels` in `appweaver.schema.json`                            |
| `contracts`      | `{ contract, provider: () => string }[]` | The contracts it declares, with the function reading the provider key, i.e. `() => searchConfig.PROVIDER`                                            |
| `providers`      | `{ contract, name, load, auto? }[]`      | Its contract implementations. `load` imports the class lazily (`() => import('./gcs-storage')`), `auto` is `true`, `'fallback'` or `false`           |
| `services`       | `{ load, requires? }[]`                  | Classes defined at startup by their class name, with their lifecycle hooks and health checks; `requires` lists the contracts that must be provided   |
| `setup`          | `(context) => unknown`                   | Run after the providers and services of every module, before the `main` parts and the application files (see below)                                  |
| `resources`      | `() => import(...)`                      | A file exporting its models, resource services and policies, loaded by the `setup` of `@appweaver/data`, and by `weaver generate`                    |
| `main`           | `() => import(...)`                      | Code run at startup: scheduled jobs, queue workers, event listeners                                                                                  |
| `web`            | `() => import(...)`                      | Its resource routes, custom routes (`registerRoute`) and plugins (`registerPlugin`), loaded by the `setup` of `@appweaver/web`                       |
| `seeders`        | `string`                                 | The absolute path of its seeders directory, run by `weaver seed` before the seeders of the application                                               |
| `sql`            | `string`                                 | The absolute path of its SQL migrations directory, applied by `weaver migrate` ([database.md](./database.md#sql-migrations))                         |
| `tasks`          | `string`                                 | The absolute path of its tasks directory (`createTask` files), listed and run by `weaver run`, overridden by a task of the application               |
| `locales`        | `string`                                 | The absolute path of its translations, overridden by the ones of the application                                                                     |
| `templates`      | `string`                                 | The absolute path of its templates, overridden by the ones of the application                                                                        |

Every part is imported lazily and only when used: a driver only when it is selected, `web` only with a server. Keep
the routes in `web`, not in `resources`, so the module also works without a server.

`setup` receives `{ modules, scanPath, params }`: the enabled manifests in their load order, the source directory of
the application (`./dist/src`) and the parameters given to `createApp` (`resourcePaths`, `autoLoadResources`, ...).
It is how a module loads what it brings from the application or the other modules, the way `@appweaver/data` loads the
resources and `@appweaver/web` the routes:

```ts
export default defineModule({
  name: '@acme/appweaver-jobs',
  setup: async ({ modules, scanPath }) =>
    (await import('./load-jobs')).loadJobs(modules, scanPath)
});
```

`isModule(value)` checks a manifest, and `PROVIDER_AUTO` / `PROVIDER_NONE` hold `'auto'` and `'none'`. A manifest is
marked with `Symbol.for('appweaver.module')`, so it is recognized whichever copy of `@appweaver/common` defined it.

The directories of `seeders`, `tasks`, `locales` and `templates` are absolute, i.e. `path.join(__dirname, 'locales')` in
`module.ts`, so they point to the build output of a package or a local module:

- `weaver seed` (`createSeeder`) runs the seeders of the modules first, in their load order, each recorded under the
  name of its module (`appweaver-newsletter/1-lists`), then the seeders of the application. A module declaring
  `seeders` keeps the `Seeder` model in `weaver generate`.
- The `LocaleService` reads the translation files of the modules, then of `LOCALE_PATH`, a key of the application
  replacing the same key of a module.
- The Handlebars engine reads the templates of the modules, then of `TEMPLATE_PATH`, a template of the application
  replacing the template of a module with the same name and locale, so an application restyles the email of a module
  by adding the file of the same name.

`moduleDirectories('locales' | 'templates' | 'seeders')` of `@appweaver/core` returns the directories of the enabled
modules, for a driver of another engine. A config section is registered when its file is imported (the manifest
imports it to list it), and the sections of `config` are parsed when the application starts, so an invalid value fails
the start instead of the first read of its key. A module ships its commands as tasks (`createTask`) in its `tasks`
directory, run by `weaver run`. Prefix their names with the module (`billing:sync`), so they never take the name of an
application task, which would replace them.

`configDefaults` gives the application the config a module needs to work, in place of the defaults of the schemas:

```ts
export default defineModule({
  name: '@acme/domain',
  resources: () => import('./resources'),
  configDefaults: {
    tenancy: { enabled: true },
    resource: { defaultLimit: 50 },
    log: { levels: { domain: 'debug' } }
  }
});
```

- The order is: the environment, the `appweaver` config files, the `configDefaults` of the modules, the schema
  defaults. An application overrides a module default like any key, and `weaver config print` names its source
  `module`.
- A module overrides the keys of the modules before it in the load order (the modules it `requires` come first); the
  sections are merged key by key, a list replaces the one before it.
- The keys may belong to any section, of the framework or of another module, and a value is validated by the schema
  of its key when the section is read, so a wrong one fails the start like one of `appweaver.json`.
- They apply once the modules are discovered, so not to the keys discovery itself reads (`app.modules`,
  `app.modulesPattern`, `app.modulesDisabled`), nor to `prisma.config.ts` and the commands refusing an unmanaged
  database, which read the config without loading the modules: keep the `database` connection, paths and `managed`
  key in the application.
- Its use is the config several applications must share, i.e. the keys changing the tables of shared models
  ([database.md](./database.md#several-applications-on-one-database)).

A module model relates to the application only through a reference resolved when the app loads, i.e. the auth model.

## Local modules

A local module lives in `src/modules/<name>/`, compiled with the application and enabled by `APP_MODULES_PATTERN`
without any config. `weaver module new <name>` creates its files:

```sh
weaver module new audit-log            # src/modules/audit-log/{module.ts,config.ts,main.ts}
weaver module new audit-log --dry-run  # print the files without writing them
```

The name is kebab-case, and the config section the camelCase of it (`auditLog`, read from `config.auditLog` and the
`AUDIT_LOG_*` variables), with an `ENABLED` key. `module.ts` names the module, its config, its `main` and its
`loggers` (`['auditLog']`), with commented `providers` and `services` entries to fill in; `main.ts` is its startup
code, logging with `createLogger('auditLog')` (see [logging](./logging.md)). The command refuses to
overwrite an existing module. A driver nests its section under its contract, so rename the section of a new driver
module (`defineConfig('storage.gcs', ...)`), as in the example below.

## Example: a Google Cloud Storage driver

The files of a local driver module:

```
src/modules/gcs/
  module.ts        the manifest
  config.ts        its config section
  gcs-storage.ts   class GcsStorage extends Storage
```

```ts
// src/modules/gcs/config.ts
import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const gcsConfig = defineConfig('storage.gcs', {
  /** The bucket the files are stored in. */
  BUCKET: Type.String(),
  /** The validity of a signed URL, milliseconds or a duration string, unless the caller gives one. Default: `'15m'`. */
  SIGNED_URL_TTL: Duration({ default: '15m' })
});
```

```ts
// src/modules/gcs/gcs-storage.ts
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Storage as GcsClient } from '@google-cloud/storage';
import {
  ContentStream,
  FileUrlOptions,
  HealthCheckResult,
  Storage,
  StoreOptions
} from '@appweaver/common';
import { gcsConfig } from './config';

export class GcsStorage extends Storage {
  private readonly _bucket = new GcsClient().bucket(gcsConfig.BUCKET);

  async onInit(): Promise<void> {}

  async store(
    fileName: string,
    data: Readable,
    options?: StoreOptions
  ): Promise<string | null> {
    await pipeline(
      data,
      this._bucket
        .file(fileName)
        .createWriteStream({ contentType: options?.contentType })
    );
    return fileName;
  }

  async stream(
    fileName: string,
    start: number,
    end?: number
  ): Promise<ContentStream | null> {
    const file = this._bucket.file(fileName);
    const [exists] = await file.exists();
    if (!exists) return null;
    const [metadata] = await file.getMetadata();
    return {
      stream: file.createReadStream({ start, end }),
      size: Number(metadata.size)
    };
  }

  async delete(fileName: string): Promise<boolean> {
    await this._bucket.file(fileName).delete({ ignoreNotFound: true });
    return true;
  }

  async exists(fileName: string): Promise<boolean> {
    const [exists] = await this._bucket.file(fileName).exists();
    return exists;
  }

  // The files route redirects to the signed URL instead of streaming the file
  async url(
    fileName: string,
    options?: FileUrlOptions
  ): Promise<string | null> {
    const ttl = options?.expiresIn ?? gcsConfig.SIGNED_URL_TTL;
    const [url] = await this._bucket
      .file(fileName)
      .getSignedUrl({ action: 'read', expires: Date.now() + ttl });
    return url;
  }

  async checkHealth(): Promise<HealthCheckResult> {
    const [exists] = await this._bucket.exists();
    return { success: exists };
  }
}
```

```ts
// src/modules/gcs/module.ts
import { defineModule, Storage } from '@appweaver/common';
import { gcsConfig } from './config';

export default defineModule({
  name: 'gcs',
  config: [gcsConfig],
  providers: [
    { contract: Storage, name: 'gcs', load: () => import('./gcs-storage') }
  ]
});
```

With the module enabled, `STORAGE_PROVIDER=auto` selects `gcs` over the `local` fallback. Its config is read under the
section of its contract, and only when the driver is selected, so the tests can keep the `local` storage:

```json
{
  "config": {
    "storage": {
      "gcs": {
        "bucket": "app-files"
      }
    }
  },
  "environments": {
    "test": {
      "storage": {
        "provider": "local"
      }
    }
  }
}
```

The same values as environment variables: `STORAGE_PROVIDER=gcs`, `STORAGE_GCS_BUCKET=app-files`.

## Health and system metrics

Every driver and service implementing `IHealthCheck` (the static `[HEALTH_CHECK] = true` and `checkHealth()`) is a
check of `GET /health/check`, up or down. An orchestrator probes `GET /health/live` (the process answers, whatever
its checks say) and `GET /health/ready` (every service started, and the instance is not stopping) instead, both
without authentication. The **system metrics** are the numbers beside it, off by default
(`healthCheck.metrics.enabled`, see [configuration](./configuration.md#system-metrics-health_check_metrics_)):

- `GET /health/metrics` answers with the latest sample of the instance answering;
- with `@appweaver/realtime`, the `health.metrics` stream pushes every sample over the WebSocket or SSE, under the key
  of the `instance.id` of the sample (see [realtime](./realtime.md#system-metrics));
- an application without the server answers `GET /health/metrics` on its health listener (`healthCheck.port`), without
  authentication;
- `inject(SystemMetricsService).snapshot()` returns it in code, and `onSample(listener)` receives every sample.

```json
{
  "timestamp": "2026-03-24T16:35:09.521Z",
  "instance": {
    "id": "api-7d9f-1",
    "hostname": "api-7d9f",
    "pid": 1,
    "uptime": 3600.5,
    "nodeVersion": "v24.7.0"
  },
  "cpu": {
    "cores": 4,
    "process": 0.12,
    "host": 0.31,
    "loadAverage": [0.5, 0.4, 0.3]
  },
  "memory": {
    "rss": 104857600,
    "heapUsed": 52428800,
    "heapTotal": 62914560,
    "heapLimit": 4345298944,
    "external": 2097152,
    "arrayBuffers": 1048576,
    "limit": 536870912,
    "available": 419430400,
    "hostTotal": 16868569088,
    "hostFree": 9000000000
  },
  "eventLoop": {
    "utilization": 0.05,
    "delay": { "mean": 0.2, "p50": 0.1, "p99": 1.5, "max": 3 }
  },
  "disks": [
    {
      "path": "/app",
      "total": 107374182400,
      "free": 64424509440,
      "used": 42949672960
    }
  ],
  "sources": {
    "storage": {
      "total": 107374182400,
      "free": 64424509440,
      "used": 42949672960
    },
    "files": { "count": 1280, "bytes": 734003200 },
    "realtime": { "connections": 12, "channels": 4, "calls": 0 }
  }
}
```

- The sizes are bytes, the shares (`cpu.process`, `cpu.host`, `eventLoop.utilization`) go from 0 to 1 and the event
  loop delays are milliseconds, each measured since the previous sample. `cpu.process` is the share of `cpu.cores`,
  the cores the process may use, so `1` is all of them.
- `cpu.host`, `memory.hostTotal` and `memory.hostFree` describe the machine, every process and container of it
  included, where `cpu.process` and the rest of `memory` describe the process.
- `memory.limit` is the limit of the container (its cgroup) when it has one, the memory of the host otherwise, and
  `memory.available` what the process may still allocate under it.
- `disks` are the filesystems of `healthCheck.metrics.diskPaths`, read every 10 seconds. `free` is what the process
  may still write, without the blocks reserved for the administrator, so `used` and `free` may add up to less than
  `total` (as in `df`).
- On Bun the `eventLoop.utilization` is `0`: the runtime does not measure it. Everything else is reported alike.
- The numbers are those of one instance. Behind a load balancer `GET /health/metrics` reaches any of them, told by its
  `instance.id` (`<hostname>-<pid>`); the history, the alerts and the sums over the instances belong to an
  OpenTelemetry backend, which receives the same readings of the process (see
  [telemetry](./telemetry.md#process-metrics)).

Who reads them: the users of the health check (`healthCheck.auth`, `healthCheck.roles`, `healthCheck.permissions`),
unless `healthCheck.metrics.roles` or `healthCheck.metrics.permissions` name others. The roles and permissions require
authentication on their own, so a public health check keeps its metrics for the admins:

```json
{
  "healthCheck": {
    "auth": false,
    "metrics": { "enabled": true, "roles": ["Admin"] }
  }
}
```

Without roles or permissions every signed-in user reads them, like the health check. They name the host, the paths of
the disks and the runtime version, so an application whose users register themselves sets
`healthCheck.metrics.roles`.

### Metrics sources

A section of `sources` comes from a class of the application context implementing `IMetricsSource`. The framework
brings `storage` (the filesystem of the `local` storage), `files` (the stored files and their bytes, from the database,
every minute) and `realtime` (the connections, the subscribed channels and the streaming calls of the instance). A
service of the application or of a module adds its own:

```ts
// src/features/billing/invoice-metrics.ts
import {
  IMetricsSource,
  METRICS_SOURCE,
  MetricsSourceConfig,
  MetricsValues
} from '@appweaver/common';
import { define, injectService } from '@appweaver/core';

export class InvoiceMetrics implements IMetricsSource {
  static [METRICS_SOURCE] = true;

  async collectMetrics(): Promise<MetricsValues> {
    const invoices = injectService('Invoice');
    return { open: await invoices.count({ status: 'open' }) };
  }

  // Optional: the name of the section (default: the class name, uncapitalized) and the milliseconds between two
  // collections (default: every sample), for values costing a query
  metricsSourceConfig(): MetricsSourceConfig {
    return { name: 'invoices', interval: 30_000 };
  }
}

define(InvoiceMetrics);
```

- The values are flat: numbers, or the strings, booleans and nulls describing them. Anything else (an object, an
  array, a date) is left out of the section, and a number that is none (`NaN`) is reported as `null`.
- A source answering with a promise is collected in the background and its last values are kept until its `interval`
  passed, so a slow source never delays a sample. One answering at once (a counter kept in memory) is read with the
  sample itself. A source that throws is left out of the samples, with one warning of the `health` logger until
  it succeeds again.
- A driver is a source the same way, beside its health check (`FilesystemStorage` reports its `storage` section).

## Maintenance jobs

The jobs keeping the data in shape run on their schedule in every instance, never two runs of a job at once, registered
with `defineMaintenanceJob` of `@appweaver/core` by the framework or by a module or the application:

| Job                      | Module   | Deletes                                                                                          | Schedule |
| ------------------------ | -------- | ------------------------------------------------------------------------------------------------ | -------- |
| `auditRetention`         | data     | The audit log entries older than the retention of their category (`audit.retention`)             | `1h`     |
| `timeseriesRetention`    | data     | The time series points older than the retention of their model (the `database` provider)         | `1h`     |
| `fileVersionsPrune`      | data     | The file versions older than the `maxAge` of their field                                         | `1h`     |
| `oneTimeTokens`          | data     | The expired one-time tokens of the `database` security store                                     | `1h`     |
| `authSessions`           | data     | The expired refresh token sessions of the `database` session store                               | `1h`     |
| `softDeletePurge`        | data     | The records soft deleted longer ago than the `softDelete.purgeAfter` of their model              | `1d`     |
| `paymentEventsRetention` | payments | The processed webhook events and the delivered events of the payments older than their retention | `1h`     |

`@appweaver/data` also registers `fileProcessing` (`5m`), deleting nothing: it sends the files whose
[background processing](./storage.md#background-processing) did not complete to the queue again, when a file field is
processed in the background.

`@appweaver/payments` also registers two jobs deleting nothing: `paymentsReconcile` (`5m`) reads the payments and
subscriptions in a state that is not final from their gateways again, and `paymentsRedeliver` (`1m`) queues the
webhook events and the events of the payments no job finished (see [payments](./payments.md#maintenance-jobs)).

With `@appweaver/data`, `@appweaver/blockchain` registers `blockchainRetention` (`1h`), deleting the final
transactions and the processed contract events older than their retention, `blockchainTransactionsMonitor`, reading
the sent transactions that are not final from their networks again, and `blockchainEventsPoll`, reading the new
events of the contract listeners (see [blockchain](./blockchain.md#health-telemetry-and-maintenance)).

With `@appweaver/data`, `@appweaver/messaging` registers `messagingPoll`, reading the new messages of the polled and
the watched channels, `messagingRedeliver`, handing the stored messages no handler finished to their listeners
again (both every `messaging.pollingInterval`), `messagingRetention` (`1h`), deleting the processed messages
older than their retention, and `messagingSentHistoryRetention` (`1h`), deleting the stored sent messages by the age and
the number their channel keeps (see [messaging](./messaging.md#health-telemetry-and-maintenance)).

A job runs only when it applies (the audit log enabled with a retention, a model with a `purgeAfter`, ...), on a
timer for an interval, or as a job of the `Scheduler` (`@appweaver/cron`) for a cron expression, and takes a lock of
the `Memory` provider for its run, so with `redis` one instance runs it and the others skip it. A run is recorded in
the `Memory` too, so it happens once per interval (or once per cron tick, within 30 seconds, less for a schedule ticking more often) whatever the instances
starting at different times, and an interval longer than the 24.8 days of a Node timer is waited in steps. Its deletes
run in batches of `maintenance.batchSize` (`1000`). `maintenance.jobs.<name>.schedule` and `.enabled` change a job,
`maintenance.enabled: false` turns them off in an instance, i.e. the API instances of a cluster running them from a
Kubernetes cron job with `weaver run maintenance <name>` (`weaver run maintenance` lists them, and refuses a job that
does not apply, its feature being off).

```ts
// src/invites/index.ts, an application file (app.scanFilesPattern), or the main of a module: never src/main.ts,
// which weaver run does not load
import { defineMaintenanceJob } from '@appweaver/core';

defineMaintenanceJob({
  name: 'expiredInvites',
  description: 'Deletes the invites expired a week ago.',
  schedule: '0 4 * * *', // a cron expression, or an interval: '1h', 3_600_000
  applies: () => invitesConfig.ENABLED,
  run: async ({ now, batchSize }) => deleteExpiredInvites(now, batchSize) // the number of records removed
});
```

A model removes its soft deleted records once deleted for a time with `softDelete: { purgeAfter: '90d' }`, the rows
deleted directly, their related rows following the `onDelete` of the database, and the stored files of the `files`
of the model deleted with them.

## Package modules

The `src/` directory of a package is what a local module is in `src/modules/<name>/`, so a local module that imports
nothing of the application through the `@/` aliases moves into a package unchanged:

```jsonc
// package.json
{
  "name": "@acme/appweaver-gcs",
  "keywords": ["appweaver-module"],
  "appweaver": { "module": "./dist/module.js" },
  "dependencies": { "@google-cloud/storage": "^7.0.0" },
  "peerDependencies": {
    "@appweaver/common": "^2.0.0",
    "@appweaver/core": "^2.0.0"
  }
}
```

```ts
// src/module.ts
export default defineModule({
  name: '@acme/appweaver-gcs', // the package name
  framework: '^2.0.0',
  config: [gcsConfig],
  loggers: ['gcs'], // the createLogger('gcs') of its sources
  providers: [
    { contract: Storage, name: 'gcs', load: () => import('./gcs-storage') }
  ]
});
```

- Name the package `appweaver-<name>` or `@scope/appweaver-<name>`, with the npm keyword `appweaver-module`.
- `@appweaver/common` and `@appweaver/core` are peer dependencies, never dependencies, so the application keeps one
  dependency injection context, as are `@appweaver/data` and `@appweaver/web` for a module importing their factories,
  services or routes.
- A module the package `requires` is a dependency of it (`@appweaver/bullmq` depends on `@appweaver/redis`), so
  installing the package brings and enables it, or a peer dependency the application installs too (`@appweaver/web`
  on `@appweaver/data`).
- The application enables the package by installing it as a dependency (not a dev dependency).
- Never ship a `ResourceRegistry` augmentation for the models of the package: the application's `weaver generate`
  registers them (it skips the registry when run in a module package, and leaves out the models of a package that
  registers them anyway).
- Import the framework by its entry points only, since every `@appweaver/*` package declares them in its `exports`:
  the package names, `@appweaver/core/config` and `@appweaver/data/config` (the config sections),
  `@appweaver/core/drivers` (the in-process drivers) and `@appweaver/core/internal` (the application `context`, the
  transaction scope, `LifecycleManager`, `loadProviders` and the lease helpers `leaseFree`, `leaseEnd` and
  `withLease`, which can change in a minor release, so pin the `framework` range). Node refuses a deep import such as `@appweaver/core/context/context`.
- A driver nests its config section under its contract (`storage.gcs`, like `mailer.smtp`), any other module takes its
  own top-level section. Two packages may define the same section path with their own keys (`healthCheck` in core and
  web, `security.oauth2` in data and web), but a flattened key belongs to one section only.

### Creating a module package

`npm create @appweaver module` creates a module package, ready to test and publish:

```sh
npm create @appweaver module @acme/appweaver-gcs "Google Cloud Storage driver" -- --contract storage
npx @appweaver/create module @acme/appweaver-audit                       # a feature module
npx @appweaver/create module appweaver-postmark --contract mailer -o ./postmark
npx @appweaver/create module @acme/appweaver-vonage "Vonage SMS sender" --contract sms
```

| Option                   | Description                                                                      | Default                        |
| ------------------------ | -------------------------------------------------------------------------------- | ------------------------------ |
| `<package>`              | npm name of the package, i.e. `@acme/appweaver-gcs`                              | —                              |
| `[description]`          | Description of the package                                                       | `Appweaver module`             |
| `-o, --output-dir <dir>` | Directory of the package                                                         | package name without its scope |
| `--contract <contract>`  | Contract its driver implements: `storage`, `mailer`, `sms`, `none` for a feature | `none`                         |
| `-f, --force`            | Create the package in a directory that is not empty, overwriting its files       | refused                        |

The short name of the module strips the scope and the `appweaver-` prefix (`@acme/appweaver-gcs` → `gcs`), and is the
name of its provider. The package holds:

| File                                              | Holds                                                                                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `package.json`                                    | The `appweaver.module` field, the keyword `appweaver-module`, `@appweaver/common`, `@appweaver/core` and TypeBox as peer dependencies            |
| `src/module.ts`                                   | The manifest, named after the package, with its `framework` range and its provider or `main`                                                     |
| `src/config.ts`                                   | Its section: `<contract>.<name>` for a driver (`storage.gcs`, `STORAGE_GCS_*`), `<name>` for a feature module                                    |
| `src/storage.ts` / `src/mailer.ts` / `src/sms.ts` | The driver class `<Name>Storage` / `<Name>Mailer` / `<Name>Sms`, an in-memory stub passing the contract suite, to replace with the service calls |
| `src/main.ts`                                     | The startup code of a feature module, logging with `createLogger('<name>')` (`log.levels.<name>`)                                                |
| `test/*.test.ts`                                  | The contract suite of the driver, or a test of the manifest and its `loggers` (`sourceLoggerNames`)                                              |
| `tsconfig*.json`, `jest.config.json`, `README.md` | The build, the Jest setup with SWC, and the usage                                                                                                |

```sh
cd appweaver-gcs && npm install && npm test && npm publish
```

### Testing a driver

`@appweaver/testing` holds a contract suite per contract, testing a driver against the behavior every driver of it
shares. Call it at the top level of a test file with the name of the driver and a function creating it, a fresh
instance for every test:

```ts
// test/gcs-storage.test.ts
import { testStorageContract } from '@appweaver/testing';
import { GcsStorage } from '../src/gcs-storage';

testStorageContract('GcsStorage', () => new GcsStorage());
```

A driver of an external service runs the suite on an in-memory stand-in of its client, the way `@appweaver/redis` runs
`testMemoryContract` on `ioredis-mock` (`jest.mock('ioredis', ...)`), or on a real service in an integration test.

| Suite                          | Contract           | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `testMemoryContract`           | `Memory`           | Values and their expiry, a value JSON cannot hold refused, `exists` and `delete`, key patterns, locks, the health check                                                                                                                                                                                                                                                                                                                                                                        |
| `testStorageContract`          | `Storage`          | Storing and streaming a file and a byte range, `exists`, `delete`, `url`, the health check                                                                                                                                                                                                                                                                                                                                                                                                     |
| `testQueueContract`            | `Queue`            | A job processed by a worker and its result, outside of the context of its sender, a failed job, a given job id and an ignored send of one still queued, closing a queue, the health check                                                                                                                                                                                                                                                                                                      |
| `testSchedulerContract`        | `Scheduler`        | Adding, starting, stopping and removing a job, an unknown job id (yearly jobs, none ticks)                                                                                                                                                                                                                                                                                                                                                                                                     |
| `testMailerContract`           | `Mailer`           | Sending an email with every field of the contract, the health check                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `testAiDriverContract`         | `AiDriver`         | A text answer, a tool call and a conversation with its result, the JSON mode, a stream and a streamed tool call, the embeddings (unless `embeddings: false`), the capabilities and the health check                                                                                                                                                                                                                                                                                            |
| `testSmsContract`              | `SmsSender`        | Sending a text message with and without a sender, the name of its health check, the health check                                                                                                                                                                                                                                                                                                                                                                                               |
| `testPaymentGatewayContract`   | `PaymentGateway`   | The capabilities (an undeclared one throws `PAYMENT_CAPABILITY_UNSUPPORTED`), a customer, a payment the client confirms and its idempotency key, cancelling, an unknown payment, a hosted checkout, a setup, the prices and the portal, a rejected webhook signature, the health check; with the `savedMethod`, `priceId` and `signedWebhook` options also a charge, a refund, a capture, the saved methods, a subscription and a verified webhook                                             |
| `testBlockchainDriverContract` | `BlockchainDriver` | Addresses, generated keys and the accounts of their private key and mnemonic, message signatures, sign-in messages, typed data, the calls of a capability the driver does not declare (`BLOCKCHAIN_CAPABILITY_UNSUPPORTED`), all without a node; the account of an outside signer with the `signer` hook; signing a transaction before broadcasting it, a broadcast repeated, and the state of a sent transaction with the `funded` hook (an account that can pay on a node the test controls) |
| `testMessageChannelContract`   | `MessageChannel`   | The capabilities and the calls of a capability the driver does not declare (`MESSAGING_CAPABILITY_UNSUPPORTED`), the health check, without a provider; with its `deliver` hook, the messages pulled from a cursor in pages, read newest first and watched; with its `outbound` message, a sent message and the answer of its provider                                                                                                                                                          |
| `testTimeSeriesContract`       | `TimeSeries`       | Writing and merging points, selecting fields and ranges, ordering and limiting, every aggregate by bucket and over the range, deleting a range (a store with `supportsDelete`), the health check                                                                                                                                                                                                                                                                                               |

The suites use the `describe`, `test`, `beforeEach`, `afterEach` and `expect` globals, so they run under Jest, Vitest
(with `globals: true`) and Bun (from its `bun:test` module, since Bun gives them to the test files alone). A driver of a
remote service runs them against a test instance or emulator, the mailer suite against a test inbox or a mocked
transport, since it sends a real email, and the SMS suite against a test number or a mocked API
(`jest.spyOn(global, 'fetch')` for Twilio), and the payment gateway suite against a mocked API or a test account of the
provider, since it creates payments. The blockchain driver suite calls a node only with its `funded` hook. The message channel suite reads a provider only with its `deliver` hook, which puts a message into a mocked one. Set the config the driver reads
with `configOverrides` of `@appweaver/common` in the factory or a `beforeAll`.

A driver delivering work later in its own process (a timer, an immediate, the events of a connection) creates it in
`runInRootContext(fn)` of `@appweaver/core`, so a job, a message or a tick never runs as the request that sent it or
started the loop: with its user, its `withoutPolicies`, its transaction or its request scope. The queue and pub/sub
suites check it.

### Adding a module package

An application enables a module package by installing it as a dependency. `weaver module add` does that without
running its install scripts, then prints what it brings:

```sh
weaver module add @acme/appweaver-gcs
# Module @acme/appweaver-gcs is enabled.
#   provides Storage "gcs", select it in the provider key of the contract
```

A name that is not a scaffold module, with a scope, a `-` or a `/`, is a package, installed with
`npm install --ignore-scripts` (`bun add` on Bun), and can be mixed with the scaffold modules
(`weaver module add redis @acme/appweaver-gcs`). A package without the `appweaver.module` field, or without a valid
manifest, is reported as not a module. `--dry-run` prints the install command, and `--no-install` only adds the packages
to `package.json` and the lockfile.
