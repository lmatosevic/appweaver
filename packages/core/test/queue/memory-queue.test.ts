import {
  configOverrides,
  createLogger,
  currentTraceId,
  SpanStatusCode,
  withSpan
} from '@appweaver/common';
import { MemoryQueue } from '../../queue/memory-queue';
import {
  recordTelemetry,
  TelemetryRecorder,
  testQueueContract
} from '@appweaver/testing';

/** Waits until the condition holds or the timeout elapses. */
const waitFor = async (
  condition: () => boolean,
  timeout: number = 2000
): Promise<void> => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (condition()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for the queue');
};

describe('memory-queue', () => {
  let queue: MemoryQueue;

  beforeEach(() => {
    queue = new MemoryQueue();
  });

  afterEach(async () => {
    await queue.closeAll();
  });

  describe('get', () => {
    test('creates a queue processor on first access', () => {
      const processor = queue.get('emails');

      expect(processor.name).toBe('emails');
    });

    test('returns the same processor for the same name', () => {
      expect(queue.get('emails')).toBe(queue.get('emails'));
    });

    test('creates separate processors for different names', () => {
      expect(queue.get('emails')).not.toBe(queue.get('reports'));
    });
  });

  describe('idle queue', () => {
    // An idle queue used to look for jobs again on every tick, about a thousand timers a second
    test('stops looking for jobs once the queue is idle', async () => {
      const processor = queue.get('emails');
      const done = new Promise<void>((resolve) =>
        processor.addWorker(async () => {
          resolve();
          return true;
        })
      );
      await processor.sendJob({ n: 1 });
      await done;
      await new Promise((resolve) => setTimeout(resolve, 20));

      const timeout = jest.spyOn(global, 'setTimeout');
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));

      expect(timeout).not.toHaveBeenCalled();
      timeout.mockRestore();
    });

    test('processes a job sent after the queue went idle', async () => {
      const processor = queue.get('emails');
      const seen: number[] = [];
      processor.addWorker(async (job) => {
        seen.push(job.data.n);
        return true;
      });
      await processor.sendJob({ n: 1 });
      await new Promise((resolve) => setTimeout(resolve, 20));
      await processor.sendJob({ n: 2 });
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(seen).toEqual([1, 2]);
    });
  });

  describe('sendJob', () => {
    test('keeps a given job id', async () => {
      const job = await queue.get('emails').sendJob({}, 'a', { jobId: 'j-1' });

      expect(job.id).toBe('j-1');
    });

    test('takes the attempts from the queue config by default', async () => {
      const job = await queue.get('emails').sendJob({});

      expect(job.maxAttempts).toBe(3);
    });

    test('returns the job still in the queue for its job id', async () => {
      const processor = queue.get('emails');
      const first = await processor.sendJob({ n: 1 }, 'a', {
        jobId: 'j-1',
        delay: 50
      });

      const second = await processor.sendJob({ n: 2 }, 'a', { jobId: 'j-1' });

      expect(second).toBe(first);
      expect(second.data).toEqual({ n: 1 });
    });

    test('takes a job id again once its job completed', async () => {
      const processor = queue.get('emails');
      const processed: unknown[] = [];
      processor.addWorker(async (job) => {
        processed.push(job.data);
      });
      await processor.sendJob({ n: 1 }, 'a', { jobId: 'j-1' });
      await waitFor(() => processed.length === 1);

      const second = await processor.sendJob({ n: 2 }, 'a', {
        jobId: 'j-1',
        delay: 5000
      });
      expect(second.data).toEqual({ n: 2 });

      // The removal of the completed job keeps the later one of its id
      await new Promise((resolve) => setTimeout(resolve, 1100));
      const third = await processor.sendJob({ n: 3 }, 'a', { jobId: 'j-1' });
      expect(third).toBe(second);
    });

    test('processes a delayed job once it is due', async () => {
      const processor = queue.get('emails');
      const processed: unknown[] = [];
      processor.addWorker(async (job) => {
        processed.push(job.data);
      });

      const job = await processor.sendJob({ n: 1 }, 'a', { delay: 20 });
      expect(job.status).toBe('delayed');

      await waitFor(() => processed.length === 1);
      expect(processed).toEqual([{ n: 1 }]);
    });

    test('drops the delayed jobs of a closed queue', async () => {
      const processor = queue.get('emails');
      const processed: unknown[] = [];
      processor.addWorker(async (job) => {
        processed.push(job.data);
      });
      await processor.sendJob({ n: 1 }, 'a', { delay: 20 });

      await processor.close();
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(processed).toEqual([]);
    });

    test('processes a job with the registered worker', async () => {
      const processor = queue.get('emails');
      const processed: any[] = [];
      processor.addWorker(async (job) => {
        processed.push(job.data);
        return 'sent';
      });

      const job = await processor.sendJob({ to: 'user@test.com' });

      expect(job.id).toBeDefined();
      expect(job.status).toBe('waiting');
      await waitFor(() => processed.length === 1);
      expect(processed[0]).toEqual({ to: 'user@test.com' });
    });

    test('uses the default job name', async () => {
      const processor = queue.get('emails');

      const job = await processor.sendJob({ to: 'user@test.com' });

      expect(job.name).toBe('defaultJob');
    });

    test('keeps a custom job name', async () => {
      const processor = queue.get('emails');

      const job = await processor.sendJob({}, 'welcomeEmail');

      expect(job.name).toBe('welcomeEmail');
    });

    test('completes the job with the worker result', async () => {
      const processor = queue.get('emails');
      const completed: any[] = [];
      processor.onCompleted((job, result) => {
        completed.push({ id: job.id, result });
      });
      processor.addWorker(async () => 'sent');

      const job = await processor.sendJob({ to: 'user@test.com' });

      await waitFor(() => completed.length === 1);
      expect(completed[0]).toEqual({ id: job.id, result: 'sent' });
    });

    test('emits the active event before processing', async () => {
      const processor = queue.get('emails');
      const active: string[] = [];
      processor.onActive((job) => {
        active.push(job.id!);
      });
      processor.addWorker(async () => 'ok');

      const job = await processor.sendJob({});

      await waitFor(() => active.length === 1);
      expect(active[0]).toBe(job.id);
    });

    test('processes the jobs that were queued before the worker', async () => {
      const processor = queue.get('emails');
      await processor.sendJob({ index: 1 });
      await processor.sendJob({ index: 2 });

      const processed: any[] = [];
      processor.addWorker(async (job) => {
        processed.push(job.data);
        return 'ok';
      });

      await waitFor(() => processed.length === 2);
      expect(processed).toEqual([{ index: 1 }, { index: 2 }]);
    });

    test('delays a job by the configured delay', async () => {
      const processor = queue.get('emails');
      const processed: any[] = [];
      processor.addWorker(async (job) => {
        processed.push(job.data);
        return 'ok';
      });

      await processor.sendJob({ delayed: true }, undefined, { delay: 50 });

      expect(processed).toHaveLength(0);
      await waitFor(() => processed.length === 1);
    });

    test('rejects new jobs once the queue is closed', async () => {
      const processor = queue.get('emails');
      await processor.close();

      await expect(processor.sendJob({})).rejects.toThrow(
        'Queue emails is closed'
      );
    });
  });

  describe('sendBulkJobs', () => {
    test('creates every job of the batch', async () => {
      const processor = queue.get('emails');
      const processed: any[] = [];
      processor.addWorker(async (job) => {
        processed.push(job.data);
        return 'ok';
      });

      const jobs = await processor.sendBulkJobs([
        { data: { index: 1 } },
        { data: { index: 2 }, name: 'second' }
      ]);

      expect(jobs).toHaveLength(2);
      expect(jobs[1].name).toBe('second');
      await waitFor(() => processed.length === 2);
    });
  });

  describe('retries', () => {
    test('retries a failing job until it succeeds', async () => {
      const processor = queue.get('emails');
      let attempts = 0;
      processor.addWorker(async () => {
        attempts++;
        if (attempts < 2) {
          throw new Error('temporary failure');
        }
        return 'ok';
      });

      const warn = jest
        .spyOn(createLogger('queue'), 'warn')
        .mockImplementation();

      await processor.sendJob({}, undefined, { attempts: 3 });

      await waitFor(() => attempts >= 2);
      expect(attempts).toBe(2);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          queue: 'emails',
          attempt: 1,
          attempts: 3,
          error: 'temporary failure'
        }),
        'Job failed, retrying'
      );
      warn.mockRestore();
    });

    test('fails the job after the maximum number of attempts', async () => {
      const processor = queue.get('emails');
      const failed: Error[] = [];
      processor.onFailed((_job, error) => {
        failed.push(error);
      });
      processor.addWorker(async () => {
        throw new Error('permanent failure');
      });

      const logger = createLogger('queue');
      jest.spyOn(logger, 'warn').mockImplementation();
      const error = jest.spyOn(logger, 'error').mockImplementation();

      await processor.sendJob({}, undefined, { attempts: 2 });

      await waitFor(() => failed.length === 1);
      expect(failed[0].message).toBe('permanent failure');
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ queue: 'emails', attempts: 2 }),
        'Job failed'
      );
      jest.restoreAllMocks();
    });

    test.each([
      ['null', null],
      ['undefined', undefined],
      ['a string', 'temporary failure']
    ])('retries a job throwing %s', async (_, thrown) => {
      const processor = queue.get('emails');
      const failed: unknown[] = [];
      processor.onFailed((_job, error) => {
        failed.push(error);
      });
      let attempts = 0;
      processor.addWorker(async () => {
        attempts++;
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw thrown;
      });
      const logger = createLogger('queue');
      const warn = jest.spyOn(logger, 'warn').mockImplementation();
      jest.spyOn(logger, 'error').mockImplementation();

      await processor.sendJob({}, undefined, { attempts: 2 });

      await waitFor(() => failed.length === 1);
      expect(attempts).toBe(2);
      expect(failed).toEqual([thrown]);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ error: String(thrown), attempt: 1 }),
        'Job failed, retrying'
      );
      jest.restoreAllMocks();
    });

    test('emits an error event for a retried job', async () => {
      const processor = queue.get('emails');
      const errors: Error[] = [];
      processor.onError((error) => {
        errors.push(error);
      });
      processor.addWorker(async () => {
        throw new Error('temporary failure');
      });

      await processor.sendJob({}, undefined, { attempts: 2 });

      await waitFor(() => errors.length >= 1);
      expect(errors[0].message).toBe('temporary failure');
    });
  });

  describe('workers', () => {
    test('returns the created worker', () => {
      const processor = queue.get('emails');

      const worker = processor.addWorker(async () => 'ok');

      expect(worker.id).toBeDefined();
      expect(worker.active).toBe(true);
    });

    test('removes a worker by id', async () => {
      const processor = queue.get('emails');
      const worker = processor.addWorker(async () => 'ok');

      await expect(processor.removeWorker(worker.id)).resolves.toBe(true);
      expect(worker.active).toBe(false);
    });

    test('returns false when removing an unknown worker', async () => {
      const processor = queue.get('emails');

      await expect(processor.removeWorker('missing')).resolves.toBe(false);
    });

    test('fails to start when its jobs are left to another instance', () => {
      configOverrides.QUEUE_WORKERS = false;
      try {
        expect(() => new MemoryQueue()).toThrow(
          expect.objectContaining({ code: 'CONFIGURATION_INVALID' })
        );
      } finally {
        delete configOverrides.QUEUE_WORKERS;
      }
    });

    test('keeps jobs waiting without an active worker', async () => {
      const processor = queue.get('emails');
      const worker = processor.addWorker(async () => 'ok');
      await processor.removeWorker(worker.id);

      const job = await processor.sendJob({});

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(job.status).toBe('waiting');
    });
  });

  describe('onShutdown', () => {
    test('finishes the jobs that have a worker, and starts no other one', async () => {
      const processor = queue.get<number>('stopping');
      const finished: number[] = [];
      processor.addWorker(async (job) => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        finished.push(job.data);
      });
      await processor.sendJob(1);
      await processor.sendJob(2);

      await queue.onShutdown();
      expect(finished).toEqual([1]);

      // Sent by a service while it is destroyed: taken, though no worker is left
      await expect(processor.sendJob(3)).resolves.toMatchObject({ data: 3 });
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(finished).toEqual([1]);
    });
  });

  describe('listeners', () => {
    test('removes a registered listener', async () => {
      const processor = queue.get('emails');
      const handler = jest.fn();
      const listenerId = processor.onCompleted(handler);

      expect(processor.removeListener(listenerId)).toBe(true);

      processor.addWorker(async () => 'ok');
      await processor.sendJob({});
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(handler).not.toHaveBeenCalled();
    });

    test('returns false for an unknown listener id', () => {
      expect(queue.get('emails').removeListener('missing')).toBe(false);
    });

    test('emits the drained event once every job is processed', async () => {
      const processor = queue.get('emails');
      const drained = jest.fn();
      processor.onDrained(drained);
      processor.addWorker(async () => 'ok');

      await processor.sendJob({});

      await waitFor(() => drained.mock.calls.length > 0);
      expect(drained).toHaveBeenCalled();
    });
  });

  describe('close', () => {
    test('closes a queue by name', async () => {
      queue.get('emails');

      await expect(queue.close('emails')).resolves.toBe(true);
      expect(queue.get('emails').name).toBe('emails');
    });

    test('returns false for an unknown queue', async () => {
      await expect(queue.close('missing')).resolves.toBe(false);
    });

    test('emits the closing and closed events', async () => {
      const processor = queue.get('emails');
      const closing = jest.fn();
      const closed = jest.fn();
      processor.onClosing(closing);
      processor.onClosed(closed);

      await processor.close();

      expect(closing).toHaveBeenCalledWith('Queue is closing');
      expect(closed).toHaveBeenCalled();
    });

    test('closes every queue', async () => {
      const emails = queue.get('emails');
      const reports = queue.get('reports');

      await queue.closeAll();

      await expect(emails.sendJob({})).rejects.toThrow();
      await expect(reports.sendJob({})).rejects.toThrow();
    });
  });

  describe('checkHealth', () => {
    test('reports a successful check', async () => {
      await expect(queue.checkHealth()).resolves.toEqual({ success: true });
    });
  });
});

testQueueContract('MemoryQueue', () => new MemoryQueue());

describe('memory-queue telemetry', () => {
  let telemetry: TelemetryRecorder;
  let queue: MemoryQueue;

  beforeEach(() => {
    telemetry = recordTelemetry();
    queue = new MemoryQueue();
  });

  afterEach(async () => {
    await queue.closeAll();
    await telemetry.stop();
  });

  test('continues the trace of the sender in the worker', async () => {
    const orders = queue.get<{ id: number }, string>('orders');
    let active: string | undefined;
    orders.addWorker(async () => {
      active = currentTraceId();
      return 'charged';
    });

    await withSpan('checkout', {}, () => orders.sendJob({ id: 1 }, 'charge'));
    await waitFor(() =>
      telemetry.spans().some((span) => span.name === 'process orders')
    );

    const checkout = telemetry.span('checkout');
    const send = telemetry.span('send orders');
    const process = telemetry.span('process orders');
    expect(send.parentSpanContext?.spanId).toBe(checkout.spanContext().spanId);
    expect(process.parentSpanContext?.spanId).toBe(send.spanContext().spanId);
    expect(active).toBe(checkout.spanContext().traceId);
    expect(process.attributes).toMatchObject({
      'messaging.system': 'memory',
      'messaging.destination.name': 'orders',
      'appweaver.queue.job.name': 'charge',
      'appweaver.queue.job.attempt': 1
    });
  });

  test('records a span for every attempt of a retried job', async () => {
    const warn = jest.spyOn(createLogger('queue'), 'warn').mockImplementation();
    const orders = queue.get('orders');
    let attempts = 0;
    orders.addWorker(async () => {
      if (++attempts === 1) {
        throw new Error('declined');
      }
    });

    await orders.sendJob({}, 'charge', { attempts: 2 });
    await waitFor(() => attempts === 2);
    await waitFor(
      () =>
        telemetry.spans().filter((span) => span.name === 'process orders')
          .length === 2
    );

    const [failed, succeeded] = telemetry
      .spans()
      .filter((span) => span.name === 'process orders');
    expect(failed.status.code).toBe(SpanStatusCode.ERROR);
    expect(succeeded.attributes['appweaver.queue.job.attempt']).toBe(2);
    expect(succeeded.spanContext().traceId).toBe(failed.spanContext().traceId);
    warn.mockRestore();
  });
});
