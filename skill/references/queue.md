# Queue

The queue module provides background job processing with support for workers, retries, and lifecycle event hooks. The
`BullQueue` driver (provider `bullmq`) of `@appweaver/bullmq` uses [BullMQ](https://docs.bullmq.io/) on the Redis
connection of the `Memory` provider, and is selected when the package is installed (it brings `@appweaver/redis`, and
requires `MEMORY_PROVIDER` resolving to `redis`).
Otherwise the `MemoryQueue` of core (provider `memory`) runs the jobs in the process, losing them on a restart, which a
production application logs as a warning on startup.

A queue worker needs no server: disable `@appweaver/web` (`APP_MODULES_DISABLED=@appweaver/web`), and its workers keep
the application running. Set `HEALTH_CHECK_PORT` to answer the health checks of its container.

The instances beside it leave the jobs to it with `QUEUE_WORKERS=false` (`queue.workers`): they send their jobs, and
no worker they add runs, the ones of your code and of the framework (emails, SMS, file processing, audit, payments,
AI, ...) alike, so the same code is deployed as the API and as the worker. It needs the `bullmq` queue, which the
instances share: the `memory` queue keeps its jobs in the process, and fails to start with `CONFIGURATION_INVALID`.
A worker of such an instance is created, with its `id` and its events, and never takes a job.

## Injecting Queue

```ts
import { inject } from '@appweaver/core';
import { Queue } from '@appweaver/common';

const queue = inject(Queue);
```

---

## `Queue` — manager

#### `queue.get<Data, Response>(name)`

Returns a `QueueProcessor` for the named queue. Creates the queue if it does not exist yet.

```ts
const emailQueue = queue.get<EmailJobData, void>('emails');
```

#### `queue.close(name)`

Closes a named queue and releases its resources. Returns `true` if closed.

```ts
await queue.close('emails');
```

#### `queue.closeAll()`

Closes all open queues.

```ts
await queue.closeAll();
```

#### `queue.checkHealth()`

Returns a `HealthCheckResult` indicating whether the underlying queue backend is reachable.

### Unavailable backend

`BullQueue` needs Redis and has no fallback. The application still starts while Redis is down, but `sendJob` and
`sendBulkJobs` throw a `QueueError` with the `QUEUE_UNAVAILABLE` code right away instead of waiting for
the reconnection, so callers that must not fail should catch it. Workers pick jobs up again once Redis reconnects.
A closed queue (`close`, `closeAll`, the shutdown) refuses the new jobs with `QUEUE_CLOSED`, with every driver.
A `bullmq` close that fails (Redis dropping the connection meanwhile) still closes the workers and the connection and
rejects with the failure, as does every later `close` of that processor. `queue.close(name)` forgets the processor all
the same, so `queue.get(name)` opens a new one, and `closeAll` closes every queue before rejecting with the first
failure.

BullMQ keeps a queue under its name in the Redis database of `MEMORY_REDIS_URL`, so two applications sharing a database
share their queues of the same name, each one's workers taking the other's jobs: give each application its own
database (`redis://host:6379/1`).

---

## `QueueProcessor` — per-queue API

Obtained via `queue.get(name)`.

#### `processor.sendJob(data, name?, options?)`

Enqueues a single job. Returns the created `QueueJob`. A `jobId` is the identity of the job in the queue: a send with
the id of a job still in it (waiting, delayed, running, or a finished job the queue keeps) is ignored and returns the
existing job, with every driver, so a send can be made idempotent (``{ jobId: `invoice-${id}` }``).

| Parameter | Type              | Description                  |
| --------- | ----------------- | ---------------------------- |
| `data`    | `Data`            | Job payload                  |
| `name`    | `string`          | Optional job name/type label |
| `options` | `QueueJobOptions` | Job options, see below       |

**`QueueJobOptions`** (the same for every queue):

| Field             | Type                                                | Description                                               |
| ----------------- | --------------------------------------------------- | --------------------------------------------------------- |
| `delay`           | `number`                                            | Milliseconds to wait before the job is processed          |
| `attempts`        | `number`                                            | Attempts, the first one included (`QUEUE_RETRY_ATTEMPTS`) |
| `backoff`         | `{ type: 'fixed' \| 'exponential'; delay: number }` | Wait between the attempts (`QUEUE_RETRY_BACKOFF*`)        |
| `priority`        | `number`                                            | A lower number is processed first                         |
| `jobId`           | `string`                                            | A custom job id                                           |
| `providerOptions` | `Record<string, unknown>`                           | Options of the driver, i.e. the `JobsOptions` of BullMQ   |

The `bullmq` driver runs BullMQ 6, which has no `repeat` or `debounce` job option: a recurring job is a job of the
scheduler (`scheduler.md`), and `deduplication` replaces `debounce`.

```ts
const job = await emailQueue.sendJob(
  { to: 'alice@example.com', template: 'welcome' },
  'welcome',
  { delay: 60_000 }
);
```

#### `processor.sendBulkJobs(jobs)`

Enqueues multiple jobs in a single call. Returns an array of created `QueueJob` instances.

```ts
await emailQueue.sendBulkJobs([
  { data: { to: 'alice@example.com', template: 'welcome' } },
  { data: { to: 'bob@example.com', template: 'welcome' } }
]);
```

#### `processor.addWorker(processor, options?)`

Registers a worker function that processes jobs from the queue. Returns the created worker handle. The
`QueueWorkerOptions` take the `concurrency` (jobs processed at once, `1` by default) and the `providerOptions` of the driver.

```ts
emailQueue.addWorker(
  async (job) => {
    await sendEmail(job.data.to, job.data.template);
  },
  { concurrency: 5 }
);
```

#### `processor.removeWorker(id)`

Removes a registered worker by ID.

```ts
await emailQueue.removeWorker(workerId);
```

#### `processor.close()`

Closes this processor and its workers.

---

## Event listeners

Each listener registration method returns a listener ID. Pass it to `removeListener` to unsubscribe.

| Method                 | Trigger                                |
| ---------------------- | -------------------------------------- |
| `onCompleted(handler)` | Job finished successfully              |
| `onFailed(handler)`    | Job failed (BullMQ: every attempt)     |
| `onError(handler)`     | Worker or queue error                  |
| `onProgress(handler)`  | Job reported progress                  |
| `onActive(handler)`    | Job moved from waiting to active       |
| `onStalled(handler)`   | Job stalled (worker did not heartbeat) |
| `onDrained(handler)`   | Queue became empty                     |
| `onReady(handler)`     | Queue is ready to process jobs         |
| `onPaused(handler)`    | Queue was paused                       |
| `onResumed(handler)`   | Queue was resumed                      |
| `onClosing(handler)`   | Queue is closing                       |
| `onClosed(handler)`    | Queue closed                           |

```ts
const listenerId = emailQueue.onCompleted((job, result) => {
  logger.info(`Email job ${job.id} completed`);
});

emailQueue.onFailed((job, err) => {
  logger.error(err, `Email job failed:`);
});

// Unsubscribe later
emailQueue.removeListener(listenerId);
```

The memory queue calls the `onFailed` handlers once a job failed its last attempt, BullMQ after every attempt:
`processor.willRetry(job)` tells a failure that is retried apart.

### Waiting for a job on any instance

`JobResults` of `@appweaver/core` sends a job and waits for its result on whichever instance its worker runs, the way
`sendEmailAndWait`, `sendSmsAndWait` and `AiService.generateQueued` do. The waited job gets an ID of its own, and its
result (or the error of its last attempt) goes through the `PubSub` on the channel `queue:<name>:results`, straight to
the caller without a `PubSub`. Only the results of the waited jobs are published:

```ts
const results = new JobResults(reportQueue, 'reports', {
  toError: (error) => new Error(error.message)
});
const report = await results.wait((jobId) =>
  reportQueue.sendJob(params, 'build', { jobId })
);
```

A caller waits `queue.waitTimeout` (30 s) at most, its `timeout` option replacing it, for the subscription to the
results and the result together: beyond it the call fails with `QUEUE_JOB_TIMEOUT` (`504`), the job left to run, and a
subscription that never came is attempted again by the next call.

---

## `QueueJob` shape

```ts
type QueueJob<Data, Response> = {
  id?: string;
  name: string;
  data: Data;
  returnvalue: Response;
};
```

---

## Tracing

A job carries the OpenTelemetry trace context of the code that sent it, so the request, the `send <queue>` span, the
`process <queue>` span of every attempt and everything the worker does are one trace, across processes. Nothing is
needed in the application code, see [telemetry](./telemetry.md). A custom `Queue` driver wraps its send and its
processor with `traceQueueSend` and `traceQueueProcess` of `@appweaver/common`.

---

## Configuration

| Key                          | Type      | Default   | Description                                                                                                  |
| ---------------------------- | --------- | --------- | ------------------------------------------------------------------------------------------------------------ |
| `QUEUE_PROVIDER`             | `string`  | `'auto'`  | `auto` (`bullmq` with `@appweaver/bullmq`, otherwise `memory`), `memory`, `bullmq`, `none`, or a module path |
| `QUEUE_KEEP_COMPLETED_COUNT` | `int`     | `0`       | How many completed jobs to retain (0 = remove all)                                                           |
| `QUEUE_KEEP_COMPLETED`       | duration? | -         | How long to retain the completed jobs, milliseconds or a duration string (`'30d'`)                           |
| `QUEUE_KEEP_FAILED_COUNT`    | `int`     | `50`      | How many failed jobs to retain for inspection                                                                |
| `QUEUE_KEEP_FAILED`          | duration? | -         | How long to retain the failed jobs, milliseconds or a duration string                                        |
| `QUEUE_RETRY_ATTEMPTS`       | `int`     | `3`       | Number of retry attempts on failure                                                                          |
| `QUEUE_RETRY_BACKOFF`        | duration  | `3000`    | Backoff delay, milliseconds or a duration string                                                             |
| `QUEUE_RETRY_BACKOFF_TYPE`   | `enum`    | `'fixed'` | `fixed` or `exponential`                                                                                     |

### Keeping the finished jobs

BullMQ keeps the finished jobs of each queue in Redis by the `QUEUE_KEEP_*` keys, with a count and an age together (i.e.
`keepCompletedCount: 5000` and `keepCompleted: '30d'` keep at most 5000 jobs of the last 30 days),
which a dashboard such as Bull Board shows. The memory queue removes them right away. The queue keeps no audit trail:
a worker needs to record what it works on and the results in the database itself.

**Use `MemoryQueue` in the tests:**

```json
{
  "environments": {
    "test": {
      "queue": {
        "provider": "memory"
      }
    }
  }
}
```

---

## Real-world example

```ts
import { inject } from '@appweaver/core';
import { createLogger, Queue } from '@appweaver/common';

const logger = createLogger('reports');

type ReportJob = { userId: number; reportType: string };

export class ReportService {
  private readonly _processor = inject(Queue).get<ReportJob, void>('reports');

  constructor() {
    this._processor.addWorker(async (job) => {
      await generateReport(job.data.userId, job.data.reportType);
    });

    this._processor.onFailed((job, err) => {
      logger.error(
        err,
        `Report generation failed for user ${job?.data.userId}:`
      );
    });
  }

  async requestReport(userId: number, reportType: string): Promise<void> {
    await this._processor.sendJob({ userId, reportType });
  }
}
```
