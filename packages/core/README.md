<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The core of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/core" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/core.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/core" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/core.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/core.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/core` is the runtime of every [Appweaver](https://github.com/lmatosevic/appweaver) application, with
neither a server nor a database:

- **Modules**: the application is assembled from module manifests: the npm packages declaring an
  `appweaver.module` field (`@appweaver/data`, `@appweaver/web`, the drivers), the local `src/modules/*/module.ts`,
  and the paths of `app.modules`. A driver is selected by name in its `provider` key, `auto` by default.
- **Application**: `createApp`, the lifecycle hooks (`onInit`, `onReady`, `onShutdown`, `onDestroy`, and
  `onTerminate` last, once the drivers stopped), the health listener of the applications without a server, and the
  `weaver run` tasks of `createTask`.
- **Dependency injection**: `define`, `inject`, `injectService` and `isDefined`, the auth user context with
  `runAs`, and the transaction scope with `afterCommit`.
- **In-process drivers**: the memory, the cache, the queue, the pub/sub, the node events, the `local` file storage,
  the `json` mailer and SMS sender (writing into the log, for development and tests) and the `memory` time series.
- **Services**: `EmailService` and `SmsService` (sending through the queue, from the templates of the application),
  `CacheService`, `HealthService`, `SystemMetricsService` (the CPU, memory, event loop and disks of the instance,
  sampled with `healthCheck.metrics.enabled`), `TimeSeriesService`, the locale service and the template registration.

Everything else is a package of its own, added when the application needs it:

| Needs                              | Packages                                                                                           |
| ---------------------------------- | -------------------------------------------------------------------------------------------------- |
| A database, resources, auth models | `@appweaver/data`                                                                                  |
| An HTTP API                        | `@appweaver/web`                                                                                   |
| Redis, a persistent queue, cron    | `@appweaver/redis`, `@appweaver/bullmq`, `@appweaver/cron`                                         |
| Emails, SMS, templates             | `@appweaver/nodemailer`, `@appweaver/twilio`, `@appweaver/handlebars`                              |
| Processed uploads                  | `@appweaver/sharp` (images), `@appweaver/ffmpeg` (audio, video)                                    |
| Files in a bucket, not on one disk | `@appweaver/s3` (AWS S3, Cloudflare R2, MinIO, ...)                                                |
| Realtime, MCP, AI models           | `@appweaver/realtime`, `@appweaver/mcp`, `@appweaver/ai` with `@appweaver/openai`                  |
| Payments, blockchain               | `@appweaver/payments` with `@appweaver/stripe`, `@appweaver/blockchain` with `@appweaver/ethereum` |
| Telemetry                          | `@appweaver/opentelemetry`                                                                         |

## Installation

New projects are best created with [`@appweaver/create`](https://www.npmjs.com/package/@appweaver/create),
which installs this package along with the `weaver` CLI:

```sh
npm create @appweaver my-app
```

To add it by hand:

```sh
npm install @appweaver/core @appweaver/common @appweaver/cli
npm install -D typescript
```

## Usage

```ts
// src/main.ts
import { createApp } from '@appweaver/core';
import { logger } from '@appweaver/common';

createApp().catch((err) => logger.error(err));
```

A class is defined once and injected anywhere, and so are the drivers by their contracts:

```ts
// src/features/index.ts, loaded when the application starts
import { define, inject } from '@appweaver/core';
import { Queue } from '@appweaver/common';

export class ReportService {
  private readonly _queue = inject(Queue);

  async schedule(month: string): Promise<void> {
    await this._queue.get<{ month: string }, void>('reports').sendJob({ month });
  }
}

define(ReportService);
```

A task runs with the application from the command line, then exits:

```ts
// src/tasks/reports/monthly.ts, run with `weaver run reports:monthly 2026-10`
import { createTask, inject } from '@appweaver/core';
import { ReportService } from '../../features';

export default createTask({
  description: 'Schedules the report of a month.',
  arguments: { month: { required: true } },
  run: async ({ args }) => {
    await inject(ReportService).schedule(args.month);
  }
});
```

## Documentation

- [Modules reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/modules.md) – the manifests, the providers, the local modules and the module packages
- [Dependency injection reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/dependency-injection.md) – `define`, `inject`, `injectService` and the lifecycle hooks
- [Configuration reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/configuration.md) – every config key, its type and its default
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
