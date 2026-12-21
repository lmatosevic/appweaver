<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The BullMQ driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/bullmq" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/bullmq.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/bullmq.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/bullmq" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/bullmq.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/bullmq.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/bullmq` is the [BullMQ](https://docs.bullmq.io) queue of
[Appweaver](https://github.com/lmatosevic/appweaver): background jobs kept in Redis, so they survive a restart and are
shared by every instance of the application. It is a module enabled by installing it, which provides the `bullmq`
`Queue` provider. With `auto`, the default of the `queue.provider` config key, it is selected whenever the module is
installed; without it the jobs run in the in-memory queue of `@appweaver/core`, lost on a restart.

## Installation

```sh
npm install @appweaver/bullmq
```

or `weaver module add queue` in a project created with `@appweaver/create`.

It requires `@appweaver/redis`, a dependency of this package, and the `redis` memory provider: the queue uses its
connection.

## Configuration

```json
{
  "config": {
    "memory": { "redis": { "url": "redis://localhost:6379/0" } },
    "queue": { "retryAttempts": 3, "retryBackoff": 3000, "keepFailedCount": 50 }
  },
  "environments": {
    "test": { "queue": { "provider": "memory" } }
  }
}
```

The queues are kept under their names in the Redis database of `memory.redis.url`, so two applications sharing a
database share their queues: give each application a database of its own (`redis://host:6379/1`).

## Usage

The code uses the `Queue` contract of `@appweaver/common`, the same with every queue driver:

```ts
import { inject } from '@appweaver/core';
import { Queue } from '@appweaver/common';

const invoices = inject(Queue).get<{ orderId: number }, void>('invoices');

// The worker, on every instance of the application
invoices.addWorker(
  async (job) => {
    await createInvoice(job.data.orderId);
  },
  { concurrency: 5 }
);

// A job, retried with the `queue.retryAttempts` and `queue.retryBackoff` of the config
await invoices.sendJob({ orderId: 7 }, 'create', {
  delay: 60_000,
  jobId: 'invoice-7' // a second send with the same id is ignored
});
```

While Redis is down, `sendJob` fails right away with `QUEUE_UNAVAILABLE` instead of waiting for the reconnection, and
the workers pick the jobs up again once it is back. The emails of `EmailService`, the messages of `SmsService` and the
background processing of the uploaded files go through the same queue.

## Documentation

- [Queue reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/queue.md) – the jobs, the workers, their options and the events of a queue
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
