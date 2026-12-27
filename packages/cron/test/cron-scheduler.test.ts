import { CronScheduler } from '../cron-scheduler';
import { currentAuthUser, runAs } from '@appweaver/core';
import {
  configOverrides,
  createLogger,
  currentTraceId,
  JobParams,
  SpanStatusCode,
  withSpan
} from '@appweaver/common';
import {
  recordTelemetry,
  TelemetryRecorder,
  testSchedulerContract
} from '@appweaver/testing';

describe('cron-scheduler', () => {
  let scheduler: CronScheduler;

  beforeEach(() => {
    scheduler = new CronScheduler();
  });

  afterEach(async () => {
    await scheduler.stopAll();
  });

  const job = (onTick = jest.fn()) => ({
    cronTime: '0 0 * * *',
    onTick,
    start: false
  });

  describe('addJob', () => {
    test('registers a job and returns its id', () => {
      const jobId = scheduler.addJob(job());

      expect(typeof jobId).toBe('string');
      expect(scheduler.getJob(jobId)).toBeDefined();
    });

    test('registers every job under its own id', () => {
      const first = scheduler.addJob(job());
      const second = scheduler.addJob(job());

      expect(first).not.toBe(second);
      expect(scheduler.getJob(first)).not.toBe(scheduler.getJob(second));
    });

    test('creates the job with the configured cron time', () => {
      const jobId = scheduler.addJob(job());

      expect(scheduler.getJob(jobId)!.cronTime.source).toBe('0 0 * * *');
    });

    test.each([
      [
        { cronTime: '61 * * * *' },
        "Invalid schedule '61 * * * *' of the job reports: Field value (61) is out of range"
      ],
      [
        { cronTime: '0 0 31 2 *' },
        "Invalid schedule '0 0 31 2 *' of the job reports: Something went wrong."
      ],
      [
        { cronTime: '* * * * *', timeZone: 'Mars/Base' },
        "Invalid schedule '* * * * *' of the job reports: Invalid timezone."
      ],
      [
        { cronTime: new Date('2020-01-01T00:00:00.000Z') },
        "Invalid schedule '2020-01-01T00:00:00.000Z' of the job reports: WARNING: Date in past."
      ]
    ])('refuses the invalid schedule %j', (params, message) => {
      expect(() =>
        scheduler.addJob({ ...params, name: 'reports', onTick: jest.fn() })
      ).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining(message)
        })
      );
    });
  });

  describe('startJob', () => {
    test('runs the job outside of the context of the call adding it', async () => {
      const users: unknown[] = [];
      const ticked = new Promise<void>((resolve) => {
        runAs({ id: 'starter' } as never, () =>
          scheduler.startJob(
            scheduler.addJob({
              cronTime: '* * * * * *',
              onTick: () => {
                users.push(currentAuthUser());
                resolve();
              }
            })
          )
        );
      });

      await ticked;

      expect(users).toEqual([undefined]);
    });
  });

  describe('getJob', () => {
    test('returns undefined for an unknown job id', () => {
      expect(scheduler.getJob('missing')).toBeUndefined();
    });
  });

  describe('startJob / stopJob', () => {
    test('starts a registered job', () => {
      const jobId = scheduler.addJob(job());

      expect(scheduler.startJob(jobId)).toBe(true);
      expect(scheduler.getJob(jobId)!.isActive).toBe(true);
    });

    test('stops a running job', async () => {
      const jobId = scheduler.addJob(job());
      scheduler.startJob(jobId);

      await expect(scheduler.stopJob(jobId)).resolves.toBe(true);
      expect(scheduler.getJob(jobId)!.isActive).toBe(false);
    });

    test('returns false for an unknown job id', async () => {
      expect(scheduler.startJob('missing')).toBe(false);
      await expect(scheduler.stopJob('missing')).resolves.toBe(false);
    });
  });

  describe('startAll', () => {
    test('starts every registered job', () => {
      const first = scheduler.addJob(job());
      const second = scheduler.addJob(job());

      scheduler.startAll();

      expect(scheduler.getJob(first)!.isActive).toBe(true);
      expect(scheduler.getJob(second)!.isActive).toBe(true);
    });

    test('keeps already running jobs running', () => {
      const jobId = scheduler.addJob(job());
      scheduler.startJob(jobId);

      scheduler.startAll();

      expect(scheduler.getJob(jobId)!.isActive).toBe(true);
    });
  });

  describe('onShutdown', () => {
    test('stops every job before the services are destroyed', async () => {
      const jobId = scheduler.addJob(job());
      scheduler.startAll();

      await scheduler.onShutdown();

      expect(scheduler.getJob(jobId)!.isActive).toBe(false);
    });
  });

  describe('stopAll', () => {
    test('stops every running job', async () => {
      const first = scheduler.addJob(job());
      const second = scheduler.addJob(job());
      scheduler.startAll();

      await scheduler.stopAll();

      expect(scheduler.getJob(first)!.isActive).toBe(false);
      expect(scheduler.getJob(second)!.isActive).toBe(false);
    });

    test('stops the running jobs registered after a stopped one', async () => {
      const stopped = scheduler.addJob(job());
      const running = scheduler.addJob(job());
      scheduler.startAll();
      await scheduler.stopJob(stopped);

      await scheduler.stopAll();

      expect(scheduler.getJob(stopped)!.isActive).toBe(false);
      expect(scheduler.getJob(running)!.isActive).toBe(false);
    });

    test('waits for a running job of a single run', async () => {
      let finished = false;
      let started!: () => void;
      const running = new Promise<void>((resolve) => (started = resolve));
      const jobId = scheduler.addJob({
        cronTime: new Date(Date.now() + 1000),
        onTick: async () => {
          started();
          await new Promise((resolve) => setTimeout(resolve, 200));
          finished = true;
        },
        providerOptions: { start: false }
      });
      const cronJob = scheduler.getJob(jobId)!;
      void cronJob.fireOnTick();
      await running;

      await scheduler.stopAll();

      expect(cronJob.isActive).toBe(false);
      expect(finished).toBe(true);
    });

    test('does nothing without registered jobs', async () => {
      await expect(scheduler.stopAll()).resolves.toBeUndefined();
    });
  });

  describe('removeJob', () => {
    test('stops and removes a job', async () => {
      const jobId = scheduler.addJob(job());
      scheduler.startJob(jobId);

      await expect(scheduler.removeJob(jobId)).resolves.toBe(true);
      expect(scheduler.getJob(jobId)).toBeUndefined();
    });

    test('returns false for an unknown job id', async () => {
      await expect(scheduler.removeJob('missing')).resolves.toBe(false);
    });
  });

  describe('onDestroy', () => {
    test('stops every job', async () => {
      const jobId = scheduler.addJob(job());
      scheduler.startAll();

      await scheduler.onDestroy();

      expect(scheduler.getJob(jobId)!.isActive).toBe(false);
    });
  });

  describe('job execution', () => {
    test('runs the job handler on tick', async () => {
      const onTick = jest.fn();
      const jobId = scheduler.addJob({
        cronTime: '* * * * * *',
        onTick,
        providerOptions: { start: false }
      });

      const cronJob = scheduler.getJob(jobId)!;
      await cronJob.fireOnTick();

      expect(onTick).toHaveBeenCalled();
    });
  });
});

testSchedulerContract('CronScheduler', () => new CronScheduler());

describe('cron-scheduler telemetry', () => {
  let telemetry: TelemetryRecorder;
  let scheduler: CronScheduler;

  const run = async (params: Partial<JobParams>) => {
    const jobId = scheduler.addJob({
      cronTime: '0 0 * * *',
      onTick: () => undefined,
      providerOptions: { start: false },
      ...params
    });
    await scheduler.getJob(jobId)!.fireOnTick();
    return jobId;
  };

  beforeEach(() => {
    telemetry = recordTelemetry();
    scheduler = new CronScheduler();
  });

  afterEach(async () => {
    await scheduler.stopAll();
    await telemetry.stop();
    delete configOverrides.TELEMETRY_INSTRUMENTATIONS_SCHEDULER;
  });

  test('runs a tick in the root span of a new trace, named after the job', async () => {
    let active: string | undefined;

    const jobId = await withSpan('caller', {}, () =>
      run({ name: 'reports:daily', onTick: () => (active = currentTraceId()) })
    );

    const span = telemetry.span('scheduler reports:daily');
    expect(span.parentSpanContext).toBeUndefined();
    expect(active).toBe(span.spanContext().traceId);
    expect(span.attributes).toEqual({
      'appweaver.scheduler.job.id': jobId,
      'appweaver.scheduler.job.name': 'reports:daily',
      'appweaver.scheduler.job.cron': '0 0 * * *'
    });
    const duration = await telemetry.metric('appweaver.scheduler.job.duration');
    expect(duration?.dataPoints[0].attributes).toEqual({
      'appweaver.scheduler.job.name': 'reports:daily'
    });
  });

  test('names the span of a job without a name after its id', async () => {
    const jobId = await run({ cronTime: new Date(Date.now() + 60_000) });

    expect(telemetry.span('scheduler job').attributes).toEqual({
      'appweaver.scheduler.job.id': jobId,
      'appweaver.scheduler.job.name': jobId
    });
  });

  test('records the error of a failed tick', async () => {
    const error = jest
      .spyOn(createLogger('scheduler'), 'error')
      .mockImplementation();

    await run({
      name: 'broken',
      onTick: () => {
        throw new RangeError('no data');
      }
    });

    expect(telemetry.span('scheduler broken').status.code).toBe(
      SpanStatusCode.ERROR
    );
    const duration = await telemetry.metric('appweaver.scheduler.job.duration');
    expect(duration?.dataPoints[0].attributes['error.type']).toBe('RangeError');
    error.mockRestore();
  });

  test('runs the tick without a span with the instrumentation off', async () => {
    configOverrides.TELEMETRY_INSTRUMENTATIONS_SCHEDULER = false;
    const onTick = jest.fn();

    await run({ name: 'quiet', onTick });

    expect(onTick).toHaveBeenCalled();
    expect(telemetry.spans()).toHaveLength(0);
  });
});
