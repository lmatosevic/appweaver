import {
  ConfigurationError,
  ErrorCode,
  HealthCheckResult,
  createLogger,
  errorMessage,
  Queue as CommonQueue,
  QueueHandlerResponse,
  QueueJob,
  QueueListener,
  QueueJobOptions,
  QueueProcessor,
  QueueWorkerOptions,
  uuidv4,
  QueueError,
  TraceCarrier,
  traceQueueProcess,
  traceQueueSend
} from '@appweaver/common';
import { runInRootContext } from '../context/root-context';
import { queueConfig } from './queue-config';

const logger = createLogger('queue');

const SYSTEM = 'memory';

type MemoryQueueJob<Data = any, Response = any> = QueueJob<Data, Response> & {
  status: 'delayed' | 'waiting' | 'active' | 'completed' | 'failed';
  attempts: number;
  maxAttempts: number;
  createdAt: number;
  error?: Error;
  processedAt?: number;
  finishedAt?: number;
  /** The trace context of the span that sent the job, continued by its worker */
  traceContext?: TraceCarrier;
};

type MemoryWorker<Data = any, Response = any> = {
  id: string;
  processor: (job: MemoryQueueJob<Data, Response>) => Promise<Response>;
  active: boolean;
  /** The most jobs it processes at once, and how many it does */
  concurrency: number;
  running: number;
};

type EventName =
  | 'completed'
  | 'failed'
  | 'error'
  | 'progress'
  | 'active'
  | 'stalled'
  | 'drained'
  | 'ready'
  | 'paused'
  | 'resumed'
  | 'closing'
  | 'closed';

export class MemoryQueue extends CommonQueue {
  /** @internal */
  private readonly _queues: Map<string, MemoryQueueProcessor> = new Map();

  constructor() {
    super();
    // The jobs never leave the process, so no other instance would run them
    if (!queueConfig.WORKERS) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        'The memory queue cannot leave its jobs to another instance (queue.workers: false), which needs the bullmq queue'
      );
    }
  }

  /** Finishes the running jobs and starts no other one, while the services are not destroyed yet. */
  public async onShutdown(): Promise<void> {
    await Promise.all(
      Array.from(this._queues.values(), (processor) => {
        // The jobs the services sent while stopping, which no worker started yet
        processor.startJobs();
        return processor.drain();
      })
    );
  }

  public async onDestroy(): Promise<void> {
    await this.closeAll();
  }

  public get<Data = any, Response = any>(
    name: string
  ): MemoryQueueProcessor<Data, Response> {
    let processor = this._queues.get(name);
    if (!processor) {
      processor = new MemoryQueueProcessor(name);
      this._queues.set(name, processor);
    }
    return processor;
  }

  public async close(name: string): Promise<boolean> {
    const processor = this._queues.get(name);
    if (!processor) {
      return false;
    }
    await processor.close();
    this._queues.delete(name);
    return true;
  }

  public async closeAll(): Promise<void> {
    await Promise.all(
      Array.from(this._queues.keys(), (queueName) => this.close(queueName))
    );
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    try {
      const queue = new MemoryQueueProcessor('health-check');
      await queue.close();
      return { success: true };
    } catch (e) {
      return { success: false, message: (e as Error).message };
    }
  }
}

class MemoryQueueProcessor<Data = any, Response = any> extends QueueProcessor<
  Data,
  Response,
  MemoryQueueJob<Data, Response>,
  MemoryWorker<Data, Response>
> {
  /** @internal */
  private readonly _jobs: Map<string, MemoryQueueJob<Data, Response>> =
    new Map();
  /** The jobs to process, in their order. @internal */
  private readonly _waiting = new Set<MemoryQueueJob<Data, Response>>();
  /** The jobs being processed. @internal */
  private readonly _running = new Set<Promise<void>>();
  /** @internal */
  private readonly _workers: MemoryWorker<Data, Response>[] = [];
  /** @internal */
  private readonly _listeners: Record<
    string,
    { event: EventName; listener: QueueListener }
  > = {};
  /** @internal */
  private _processing = false;
  /** Whether it starts no other job. @internal */
  private _stopped = false;
  /** @internal */
  private _closed = false;
  /** @internal */
  private _processingTimeout?: NodeJS.Timeout;
  /** @internal */
  private readonly _delayTimeouts = new Set<NodeJS.Timeout>();

  constructor(public readonly name: string) {
    super();
    this.emitEvent('ready').catch((error) => {
      logger.error(error, `Memory queue processing error`);
    });
  }

  public async sendJob(
    data: Data,
    name?: string,
    options: QueueJobOptions = {}
  ): Promise<MemoryQueueJob<Data, Response>> {
    if (this._closed) {
      throw new QueueError(
        ErrorCode.QueueClosed,
        `Queue ${this.name} is closed`,
        { queue: this.name }
      );
    }

    const jobId = options.jobId ?? uuidv4();
    const existing = this._jobs.get(jobId);
    if (existing && existing.status !== 'completed') {
      logger.debug(
        { queue: this.name, jobId, name: existing.name },
        'Job already in the queue'
      );
      return existing;
    }

    const job: MemoryQueueJob<Data, Response> = {
      id: jobId,
      name: name ?? 'defaultJob',
      data,
      returnvalue: undefined as any,
      status: 'waiting',
      attempts: 0,
      maxAttempts: options.attempts ?? queueConfig.RETRY_ATTEMPTS,
      createdAt: Date.now()
    };
    traceQueueSend(
      { system: SYSTEM, queue: this.name },
      job.name,
      (carrier) => {
        if (carrier) {
          job.traceContext = carrier;
        }
      }
    );

    this._jobs.set(jobId, job);
    if (options.delay) {
      job.status = 'delayed';
      const timeout = runInRootContext(() =>
        setTimeout(() => {
          this._delayTimeouts.delete(timeout);
          job.status = 'waiting';
          this._waiting.add(job);
          this.processJobs();
        }, options.delay)
      );
      this._delayTimeouts.add(timeout);
    } else {
      this._waiting.add(job);
      this.processJobs();
    }

    logger.debug(
      { queue: this.name, jobId, name: job.name, delay: options.delay },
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
  ): Promise<Array<MemoryQueueJob<Data, Response>>> {
    const createdJobs: MemoryQueueJob<Data, Response>[] = [];

    for (const jobSpec of jobs) {
      const job = await this.sendJob(
        jobSpec.data,
        jobSpec.name,
        jobSpec.options
      );
      createdJobs.push(job);
    }

    return createdJobs;
  }

  public addWorker(
    processor: (job: MemoryQueueJob<Data, Response>) => Promise<Response>,
    options: QueueWorkerOptions = {}
  ): MemoryWorker<Data, Response> {
    const worker: MemoryWorker<Data, Response> = {
      id: uuidv4(),
      processor,
      active: true,
      concurrency: Math.max(options.concurrency ?? 1, 1),
      running: 0
    };

    this._workers.push(worker);
    this.processJobs();

    return worker;
  }

  public async removeWorker(id: string): Promise<boolean> {
    const index = this._workers.findIndex((w) => w.id === id);
    if (index === -1) {
      return false;
    }

    this._workers[index].active = false;
    this._workers.splice(index, 1);
    return true;
  }

  public onCompleted(
    handler: (
      job: MemoryQueueJob<Data, Response>,
      result: Response,
      prev: string
    ) => QueueHandlerResponse
  ): string {
    return this.addListener('completed', handler);
  }

  public onFailed(
    handler: (
      job: MemoryQueueJob<Data, Response> | undefined,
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
      job: MemoryQueueJob<Data, Response>,
      progress: string | boolean | number | object
    ) => QueueHandlerResponse
  ): string {
    return this.addListener('progress', handler);
  }

  public onActive(
    handler: (
      job: MemoryQueueJob<Data, Response>,
      prev: string
    ) => QueueHandlerResponse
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

  /** Gives the waiting jobs to the workers with room for one, a job at a time to each. */
  public startJobs(): void {
    for (const job of this._waiting) {
      const [worker] = this._workers
        .filter(({ running, concurrency }) => running < concurrency)
        .sort((a, b) => a.running - b.running);
      if (!worker) {
        return;
      }
      this._waiting.delete(job);
      const run = this.runJob(job, worker).finally(() =>
        this._running.delete(run)
      );
      this._running.add(run);
    }
  }

  /** Starts no other job, and waits for the running ones. */
  public async drain(): Promise<void> {
    this._stopped = true;
    if (this._processingTimeout) {
      clearTimeout(this._processingTimeout);
    }
    await Promise.all(this._running);
  }

  public async close(): Promise<void> {
    this._closed = true;
    await this.emitEvent('closing', 'Queue is closing');

    // The delayed jobs are lost with the closed queue
    for (const timeout of this._delayTimeouts) {
      clearTimeout(timeout);
    }
    this._delayTimeouts.clear();

    await this.drain();

    await this.emitEvent('closed');
  }

  /** @internal */
  private addListener(event: EventName, listener: QueueListener): string {
    const listenerId = uuidv4();
    this._listeners[listenerId] = { event, listener };
    return listenerId;
  }

  /** @internal */
  private async emitEvent(event: EventName, ...args: any[]): Promise<void> {
    const handlerActions: Promise<void>[] = [];

    for (const value of Object.values(this._listeners)) {
      if (value.event !== event) {
        continue;
      }
      try {
        handlerActions.push(value.listener(...args) as Promise<void>);
      } catch (error) {
        logger.error(
          error,
          `Error occurred while handling event '${event}' for queue '${this.name}'`
        );
      }
    }

    await Promise.allSettled(handlerActions);
  }

  /** @internal */
  private removeJob(job: MemoryQueueJob<Data, Response>): void {
    if (this._jobs.get(job.id!) === job) {
      this._jobs.delete(job.id!);
    }
  }

  /** Starts the waiting jobs in the next tick, once for the jobs added together. @internal */
  private processJobs(): void {
    if (this._processing || this._stopped || this._closed) {
      return;
    }
    this._processing = true;

    // In the root context, so no job runs as the call that sent it
    this._processingTimeout = runInRootContext(() =>
      setTimeout(() => {
        this._processing = false;
        this.startJobs();
      }, 0)
    );
  }

  /** Processes a job, then the ones waiting for its worker. @internal */
  private async runJob(
    job: MemoryQueueJob<Data, Response>,
    worker: MemoryWorker<Data, Response>
  ): Promise<void> {
    worker.running++;
    try {
      await this.processJob(job, worker);
    } finally {
      worker.running--;
    }
    if (this._waiting.size > 0) {
      this.processJobs();
    } else if (this._workers.every(({ running }) => running === 0)) {
      await this.emitEvent('drained');
    }
  }

  /** @internal */
  private async processJob(
    job: MemoryQueueJob<Data, Response>,
    worker: MemoryWorker<Data, Response>
  ): Promise<void> {
    job.status = 'active';
    job.processedAt = Date.now();
    job.attempts++;

    await this.emitEvent('active', job, job.status);

    try {
      const result = await traceQueueProcess(
        { system: SYSTEM, queue: this.name },
        { id: job.id, name: job.name, attempt: job.attempts },
        job.traceContext,
        () => worker.processor(job)
      );

      job.returnvalue = result;
      job.status = 'completed';
      job.finishedAt = Date.now();

      logger.debug(
        {
          queue: this.name,
          jobId: job.id,
          name: job.name,
          durationMs: job.finishedAt - job.processedAt
        },
        'Job completed'
      );

      await this.emitEvent('completed', job, result, 'active');

      // Clean up completed job after a short delay
      setTimeout(() => this.removeJob(job), 1000);
    } catch (error) {
      job.error = error as Error;

      if (job.attempts >= job.maxAttempts) {
        job.status = 'failed';
        job.finishedAt = Date.now();

        logger.error(
          {
            err: error,
            queue: this.name,
            jobId: job.id,
            name: job.name,
            attempts: job.attempts
          },
          'Job failed'
        );

        await this.emitEvent('failed', job, error, 'active');

        // Clean up failed job after a short delay
        setTimeout(() => this.removeJob(job), 1000);
      } else {
        // Retry the job
        job.status = 'waiting';
        this._waiting.add(job);
        logger.warn(
          {
            // Any value may be thrown, `null` included
            error: errorMessage(error),
            queue: this.name,
            jobId: job.id,
            name: job.name,
            attempt: job.attempts,
            attempts: job.maxAttempts
          },
          'Job failed, retrying'
        );
        await this.emitEvent('error', error);
      }
    }
  }
}
