import {
  Job,
  JobProgress,
  JobsOptions,
  Queue,
  Worker,
  WorkerListener
} from 'bullmq';
import { Redis as RedisClient, RedisOptions } from 'ioredis';
import {
  ErrorCode,
  HealthCheckResult,
  createLogger,
  Queue as CommonQueue,
  QueueHandlerResponse,
  QueueListener,
  QueueJobOptions,
  QueueProcessor,
  QueueWorkerOptions,
  Memory,
  uuidv4,
  QueueError,
  ConfigurationError,
  TraceCarrier,
  traceQueueProcess,
  traceQueueSend
} from '@appweaver/common';
import { inject, queueConfig } from '@appweaver/core';

const logger = createLogger('queue');

const SYSTEM = 'bullmq';

/** How long a closing worker waits for its blocking connection to be created, before it is forced to close. */
const BLOCKING_READY_TIMEOUT = 1_000;

type EventName = keyof WorkerListener;

// The memory of @appweaver/redis, which creates an unguarded client
type IoRedis = Memory<RedisOptions, RedisClient> & {
  createClient(
    options: RedisOptions,
    guarded: boolean
  ): RedisClient | undefined;
};

export class BullQueue extends CommonQueue {
  /** @internal */
  private readonly _queues: Map<string, BullQueueProcessor> = new Map();
  /** @internal */
  private _healthCheckQueue?: BullQueueProcessor;

  public async onDestroy(): Promise<void> {
    try {
      await this.closeAll();
    } finally {
      await this._healthCheckQueue?.close();
    }
  }

  public get<Data = any, Response = any>(
    name: string
  ): BullQueueProcessor<Data, Response> {
    let processor = this._queues.get(name);
    if (!processor) {
      processor = new BullQueueProcessor(name);
      this._queues.set(name, processor);
    }
    return processor;
  }

  public async close(name: string): Promise<boolean> {
    const processor = this._queues.get(name);
    if (!processor) {
      return false;
    }
    try {
      await processor.close();
    } finally {
      // A processor failing to close is closed all the same, the name gets a new one
      this._queues.delete(name);
    }
    return true;
  }

  /** Finishes the running jobs and takes no other one, while the services are not destroyed yet. */
  public async onShutdown(): Promise<void> {
    const results = await Promise.allSettled(
      Array.from(this._queues.values(), (processor) => processor.drain())
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        throw result.reason;
      }
    }
  }

  public async closeAll(): Promise<void> {
    const failures: unknown[] = [];
    for (const queueName of [...this._queues.keys()]) {
      await this.close(queueName).catch((e: unknown) => {
        failures.push(e);
      });
    }
    if (failures.length) {
      throw failures[0];
    }
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    // Reused, so an outage is logged once and not on every check
    this._healthCheckQueue ??= new BullQueueProcessor('health-check');
    try {
      await this._healthCheckQueue.ensureConnected();
      return { success: true };
    } catch (e) {
      return { success: false, message: (e as Error).message };
    }
  }
}

class BullQueueProcessor<Data = any, Response = any> extends QueueProcessor<
  Data,
  Response,
  Job<Data, Response>,
  Worker<Data, Response>
> {
  /** @internal */
  private readonly _connection: RedisClient;
  /** @internal */
  private readonly _queue: Queue;
  /** @internal */
  private readonly _workers: Worker[] = [];
  /** @internal */
  private readonly _listeners: Record<
    string,
    { event: EventName; listener: QueueListener }
  > = {};
  /** The closing of the processor, shared by the calls closing it. @internal */
  private _closing?: Promise<void>;

  constructor(public readonly name: string) {
    super();
    // Unguarded, a command timeout would fail the blocking commands of the workers
    const connection = inject<IoRedis>(Memory).createClient(
      {
        connectionName: `queue:${name}`,
        maxRetriesPerRequest: null
      },
      false
    );
    if (!connection) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        'The bullmq queue needs the redis memory provider'
      );
    }
    this._connection = connection;
    this._queue = new Queue(name, {
      connection: this._connection,
      skipVersionCheck: true,
      defaultJobOptions: {
        removeOnComplete: {
          count: queueConfig.KEEP_COMPLETED_COUNT,
          age: seconds(queueConfig.KEEP_COMPLETED)
        },
        removeOnFail: {
          count: queueConfig.KEEP_FAILED_COUNT,
          age: seconds(queueConfig.KEEP_FAILED)
        },
        attempts: queueConfig.RETRY_ATTEMPTS,
        backoff: {
          delay: queueConfig.RETRY_BACKOFF,
          type: queueConfig.RETRY_BACKOFF_TYPE
        }
      }
    });

    // Without a listener BullMQ prints every reconnection error, the outage
    // itself is logged once by the Redis connection monitor
    this._queue.on('error', (error) => {
      logger.debug(error, `Queue '${name}' error`);
    });
  }

  public async sendJob(
    data: Data,
    name?: string,
    options: QueueJobOptions = {}
  ): Promise<Job<Data, Response>> {
    await this.ensureConnected();
    const added = await traceQueueSend(
      { system: SYSTEM, queue: this.name },
      name ?? 'defaultJob',
      (carrier) =>
        this._queue.add(
          name ?? 'defaultJob',
          data,
          toJobsOptions(options, carrier)
        )
    );
    const job = options.jobId ? await this.existingJob(added) : added;
    logger.debug(
      { queue: this.name, jobId: job.id, name: job.name, delay: options.delay },
      'Job added'
    );
    return job;
  }

  public async sendBulkJobs(
    jobs: Array<{
      data: Data;
      name?: string;
      options?: QueueJobOptions;
    }>
  ): Promise<Array<Job<Data, Response>>> {
    await this.ensureConnected();
    const added = await traceQueueSend(
      { system: SYSTEM, queue: this.name },
      undefined,
      (carrier) =>
        this._queue.addBulk(
          jobs.map(({ data, name, options }) => ({
            data,
            name: name ?? 'defaultJob',
            opts: toJobsOptions(options ?? {}, carrier)
          }))
        ),
      jobs.length
    );
    logger.debug({ queue: this.name, count: added.length }, 'Jobs added');
    return Promise.all(
      added.map(async (job, i) =>
        jobs[i].options?.jobId ? this.existingJob(job) : job
      )
    );
  }

  public addWorker(
    processor: (job: Job<Data, Response>) => Promise<Response>,
    options: QueueWorkerOptions = {}
  ): Worker<Data, Response> {
    const traced = (job: Job<Data, Response>) =>
      traceQueueProcess(
        { system: SYSTEM, queue: this.name },
        { id: job.id, name: job.name, attempt: job.attemptsMade + 1 },
        jobTraceContext(job),
        () => processor(job)
      );
    this.checkOpen();
    // Without skipVersionCheck: BullMQ would take Redis for 5.0 and round the
    // waits of the delayed jobs and the retries up to whole seconds
    const worker = new Worker<Data, Response>(this.name, traced, {
      ...options.providerOptions,
      ...(options.concurrency ? { concurrency: options.concurrency } : {}),
      // Never run in an instance leaving the jobs to the other ones
      ...(queueConfig.WORKERS ? {} : { autorun: false }),
      connection: this._connection,
      name: `${this.name}_${uuidv4()}`
    });

    for (const event of [
      'completed',
      'failed',
      'error',
      'progress',
      'active',
      'stalled',
      'drained',
      'ready',
      'paused',
      'resumed',
      'closing',
      'closed'
    ] as EventName[]) {
      worker.on(event, async (...args: any[]) => {
        try {
          await this.handleEvent(event, ...args);
        } catch (error) {
          logger.error(
            error,
            `Error occurred while handling event '${event}' for queue '${this.name}'`
          );
        }
      });
    }

    this.logJobs(worker);
    this._workers.push(worker);

    return worker;
  }

  public async removeWorker(id: string): Promise<boolean> {
    const index = this._workers.findIndex((w) => w.id === id);
    if (index === -1) {
      return false;
    }

    try {
      await this._workers[index].close();
      this._workers.splice(index, 1);
      return true;
    } catch (error) {
      logger.error(
        error,
        `Error occurred while removing worker with ID '${id}' from queue '${this.name}'`
      );
      return false;
    }
  }

  public onCompleted(
    handler: (
      job: Job<Data, Response>,
      result: Response,
      prev: string
    ) => QueueHandlerResponse
  ): string {
    return this.addListener('completed', handler);
  }

  public onFailed(
    handler: (
      job: Job<Data, Response> | undefined,
      error: Error,
      prev: string
    ) => QueueHandlerResponse
  ): string {
    return this.addListener('failed', handler);
  }

  public onError(handler: (error: Error) => QueueHandlerResponse): string {
    return this.addListener('error', handler);
  }

  public onProgress(
    handler: (
      job: Job<Data, Response>,
      progress: JobProgress
    ) => QueueHandlerResponse
  ): string {
    return this.addListener('progress', handler);
  }

  public onActive(
    handler: (job: Job<Data, Response>, prev: string) => QueueHandlerResponse
  ): string {
    return this.addListener('active', handler);
  }

  public onStalled(
    handler: (jobId: string, prev: string) => QueueHandlerResponse
  ): string {
    return this.addListener('stalled', handler);
  }

  public onDrained(handler: () => QueueHandlerResponse): string {
    return this.addListener('drained', handler);
  }

  public onReady(handler: () => QueueHandlerResponse): string {
    return this.addListener('ready', handler);
  }

  public onPaused(handler: () => QueueHandlerResponse): string {
    return this.addListener('paused', handler);
  }

  public onResumed(handler: () => QueueHandlerResponse): string {
    return this.addListener('resumed', handler);
  }

  public onClosing(handler: (msg: string) => QueueHandlerResponse): string {
    return this.addListener('closing', handler);
  }

  public onClosed(handler: () => QueueHandlerResponse): string {
    return this.addListener('closed', handler);
  }

  public removeListener(id: string): boolean {
    const listener = this._listeners[id];
    if (!listener) {
      return false;
    }

    delete this._listeners[id];
    return true;
  }

  /** Takes no other job and waits for the running ones, the queue still open for the jobs to send. */
  public async drain(): Promise<void> {
    const failures = await this.closeWorkers(
      this._connection.status === 'ready'
    );
    if (failures.length) {
      throw failures[0];
    }
  }

  public close(): Promise<void> {
    this._closing ??= this.closeQueue();
    return this._closing;
  }

  /**
   * Closes the queue, the workers and the connection, each even when the one before failed, so a failed close leaves
   * nothing running: the processor stays closed, and its close keeps rejecting with the first failure.
   *
   * @internal
   */
  private async closeQueue(): Promise<void> {
    const connected = this._connection.status === 'ready';
    const failures: unknown[] = [];
    const attempt = (step: () => Promise<unknown>) =>
      step().catch((e: unknown) => {
        failures.push(e);
      });

    await attempt(() => this._queue.close());
    failures.push(...(await this.closeWorkers(connected)));

    // BullMQ does not close a connection it was given
    if (connected) {
      await attempt(() =>
        this._connection.quit().catch((e: unknown) => {
          this._connection.disconnect();
          throw e;
        })
      );
    } else {
      this._connection.disconnect();
    }

    if (failures.length) {
      throw failures[0];
    }
  }

  /** Closes the workers, returning the failures. A worker closed already closes at once. @internal */
  private async closeWorkers(connected: boolean): Promise<unknown[]> {
    const results = await Promise.allSettled(
      this._workers.map(async (worker) =>
        // Running jobs cannot finish while Redis is down, nor while the worker
        // reconnects its blocking connection
        worker.close(!connected || !(await this.isBlockingReady(worker)))
      )
    );
    return results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    );
  }

  /**
   * Whether the blocking connection of a worker, the one it waits for the jobs with, is connected. BullMQ drops it when
   * a blocking command outlives its timeout, which a blocked event loop (i.e. the synchronous statements of SQLite)
   * makes happen, and a worker closing while it reconnects never finishes closing unless forced, so the application
   * would never stop. Its running jobs are then released, and retried as stalled ones. A connection still being
   * created after `BLOCKING_READY_TIMEOUT`, whose client may never resolve, is not ready either.
   *
   * @internal
   */
  private async isBlockingReady(worker: Worker): Promise<boolean> {
    const blockingClient = worker.getBackend().blockingClient;
    if (!blockingClient) {
      return true;
    }
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), BLOCKING_READY_TIMEOUT);
    });
    try {
      const client = await Promise.race([
        blockingClient.catch(() => undefined),
        timedOut
      ]);
      if (client === 'timeout') {
        return false;
      }
      return !client || client.status === 'ready';
    } finally {
      clearTimeout(timer);
    }
  }

  /** BullMQ emits the failure of every attempt, the job is retried while it has attempts left. */
  public willRetry(job: Job<Data, Response> | undefined): boolean {
    return !!job && job.attemptsMade < (job.opts.attempts ?? 1);
  }

  /**
   * Fails fast while Redis is down, the queue would otherwise wait for the
   * reconnection. Waits only for a connection that is still being established.
   *
   * @internal
   */
  public async ensureConnected(): Promise<void> {
    this.checkOpen();
    const connection = this._connection;

    if (['wait', 'connecting', 'connect'].includes(connection.status)) {
      // A connection closed while connecting emits `end`, never `ready`
      await new Promise<void>((resolve) => {
        const done = () => {
          connection.off('ready', done);
          connection.off('error', done);
          connection.off('end', done);
          resolve();
        };
        connection.once('ready', done);
        connection.once('error', done);
        connection.once('end', done);
      });
      this.checkOpen();
    }

    if (connection.status !== 'ready') {
      throw new QueueError(
        ErrorCode.QueueUnavailable,
        `Queue '${this.name}' is unavailable, Redis connection is not ready`,
        { queue: this.name }
      );
    }
  }

  /**
   * Refuses the jobs and the workers of a closed processor.
   *
   * @internal
   */
  private checkOpen(): void {
    if (this._closing) {
      throw new QueueError(
        ErrorCode.QueueClosed,
        `Queue '${this.name}' is closed`,
        { queue: this.name }
      );
    }
  }

  /**
   * Returns the job already in the queue under the id of an added one, which BullMQ ignores, returning the added job
   * with the data and the timestamp it was given instead. The stored job is told from the added one by its timestamp.
   *
   * @internal
   */
  private async existingJob(
    added: Job<Data, Response>
  ): Promise<Job<Data, Response>> {
    const timestamp = await this._connection.hget(
      this._queue.toKey(added.id!),
      'timestamp'
    );
    if (timestamp === null || Number(timestamp) === added.timestamp) {
      return added;
    }
    logger.debug(
      { queue: this.name, jobId: added.id, name: added.name },
      'Job already in the queue'
    );
    return (await Job.fromId<Data, Response>(this._queue, added.id!)) ?? added;
  }

  /** @internal */
  private addListener(event: EventName, listener: QueueListener): string {
    const listenerId = uuidv4();
    this._listeners[listenerId] = { event, listener };
    return listenerId;
  }

  /** @internal */
  private async handleEvent(event: EventName, ...args: any[]): Promise<void> {
    const handlerActions: Promise<void>[] = [];

    for (const value of Object.values(this._listeners)) {
      if (value.event !== event) {
        continue;
      }
      handlerActions.push(value.listener(...args) as Promise<void>);
    }

    await Promise.allSettled(handlerActions);
  }

  /**
   * Logs the completed, failed and stalled jobs of a worker.
   *
   * @internal
   */
  private logJobs(worker: Worker<Data, Response>): void {
    worker.on('completed', (job) =>
      logger.debug(
        {
          queue: this.name,
          jobId: job.id,
          name: job.name,
          durationMs:
            job.finishedOn && job.processedOn
              ? job.finishedOn - job.processedOn
              : undefined
        },
        'Job completed'
      )
    );
    worker.on('failed', (job, error) => {
      const fields = {
        queue: this.name,
        jobId: job?.id,
        name: job?.name,
        attempt: job?.attemptsMade,
        attempts: job?.opts.attempts
      };
      if (job && job.attemptsMade < (job.opts.attempts ?? 1)) {
        logger.warn(
          { ...fields, error: error.message },
          'Job failed, retrying'
        );
      } else {
        logger.error({ ...fields, err: error }, 'Job failed');
      }
    });
    worker.on('stalled', (jobId) =>
      logger.warn({ queue: this.name, jobId }, 'Job stalled')
    );
  }
}

/** Converts the job options of the contract into the ones of BullMQ, leaving the defaults of the queue as they are. */
function toJobsOptions(
  options: QueueJobOptions,
  carrier?: TraceCarrier
): JobsOptions {
  const { providerOptions, ...jobOptions } = options;
  return Object.fromEntries(
    Object.entries({
      ...providerOptions,
      ...jobOptions,
      // The field BullMQ stores the propagation metadata of a job in
      ...(carrier ? { telemetry: { metadata: JSON.stringify(carrier) } } : {})
    }).filter(([, value]) => value !== undefined)
  );
}

/** Reads the trace context stored with a job, by this driver or by a BullMQ telemetry of another service. */
function jobTraceContext(job: Job): TraceCarrier | undefined {
  const metadata = job.opts?.telemetry?.metadata;
  if (!metadata) {
    return undefined;
  }
  try {
    const carrier = JSON.parse(metadata);
    return typeof carrier === 'object' ? carrier : undefined;
  } catch {
    return undefined;
  }
}

/** The seconds BullMQ keeps a finished job for, from the milliseconds of the config. */
function seconds(ms?: number): number | undefined {
  return ms === undefined ? undefined : Math.ceil(ms / 1000);
}
