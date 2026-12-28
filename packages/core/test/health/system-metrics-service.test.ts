import os from 'node:os';
import path from 'node:path';
import { Value } from 'typebox/value';
import {
  configOverrides,
  createLogger,
  METRICS_SOURCE,
  MetricsSourceConfig,
  MetricsValues,
  registerSchemaFormats
} from '@appweaver/common';
import { recordTelemetry } from '@appweaver/testing';
import { define } from '../../context/dependency-injection';
import {
  SystemMetrics,
  SystemMetricsSchema
} from '../../health/metrics-schema';
import { stopProcessTelemetry } from '../../health/process-telemetry';
import { SystemMetricsService } from '../../health/system-metrics-service';
import { resetContext } from '../fixtures/context-fixture';

/** Creates a metrics source the way the framework detects them. */
function metricsSource(
  name: string,
  collect: () => MetricsValues | Promise<MetricsValues>,
  sourceConfig?: MetricsSourceConfig
) {
  const instance = {
    [METRICS_SOURCE]: true,
    collectMetrics: jest.fn(collect),
    metricsSourceConfig: sourceConfig ? () => sourceConfig : undefined
  };

  // The name of the section is derived from the constructor when not configured
  Object.defineProperty(instance.constructor, 'name', { value: name });

  return instance;
}

describe('system-metrics-service', () => {
  const logger = createLogger('health');
  let service: SystemMetricsService;

  beforeAll(() => {
    registerSchemaFormats();
  });

  beforeEach(() => {
    resetContext();
    service = new SystemMetricsService();
  });

  afterEach(async () => {
    await service.onShutdown();
    stopProcessTelemetry();
    jest.useRealTimers();
    jest.restoreAllMocks();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  afterAll(() => {
    resetContext();
  });

  describe('metricsSources', () => {
    test('returns the registered sources with their names and intervals', () => {
      define(
        metricsSource('Files', () => ({}), { name: 'files', interval: 60_000 }),
        'Files'
      );
      define(
        metricsSource('QueueStats', () => ({})),
        'QueueStats'
      );

      expect(
        service.metricsSources().map(({ name, interval }) => [name, interval])
      ).toEqual([
        ['files', 60_000],
        ['queueStats', 0]
      ]);
    });

    test('ignores the definitions that are not metrics sources', () => {
      define({ value: 'config' }, 'Config');
      define({ collectMetrics: () => ({}) }, 'Untagged');

      expect(service.metricsSources()).toHaveLength(0);
    });

    test('lists a source registered under two names once', () => {
      const source = metricsSource('Files', () => ({}), { name: 'files' });
      define(source, 'Files', 'append');
      define(source, 'FilesAlias', 'append');

      expect(service.metricsSources()).toHaveLength(1);
    });
  });

  describe('snapshot', () => {
    test('measures the process, its host and the disks', async () => {
      const metrics = await service.snapshot();

      expect(Value.Check(SystemMetricsSchema, metrics)).toBe(true);
      expect(metrics.instance).toMatchObject({
        id: service.instanceId,
        hostname: os.hostname(),
        pid: process.pid,
        nodeVersion: process.version
      });
      expect(service.instanceId).toBe(`${os.hostname()}-${process.pid}`);
      expect(metrics.cpu.cores).toBe(os.availableParallelism());
      expect(metrics.cpu.loadAverage).toHaveLength(3);
      expect(metrics.memory.rss).toBeGreaterThan(0);
      expect(metrics.memory.heapUsed).toBeLessThanOrEqual(
        metrics.memory.heapLimit
      );
      expect(metrics.disks).toEqual([
        expect.objectContaining({ path: path.resolve('.') })
      ]);
      expect(metrics.disks[0].total).toBeGreaterThan(0);
      expect(metrics.sources).toEqual({});
    });

    test('reports the limit of the container over the memory of the host', async () => {
      const limit = jest.spyOn(process, 'constrainedMemory');

      limit.mockReturnValue(64 * 1024 * 1024);
      expect((await service.snapshot()).memory.limit).toBe(64 * 1024 * 1024);

      // No limit, and one above what the host has
      limit.mockReturnValue(0);
      expect((await service.snapshot()).memory.limit).toBe(os.totalmem());
      limit.mockReturnValue(Number.MAX_SAFE_INTEGER);
      expect((await service.snapshot()).memory.limit).toBe(os.totalmem());
    });

    test('never reports more available memory than the limit', async () => {
      jest
        .spyOn(process, 'constrainedMemory')
        .mockReturnValue(64 * 1024 * 1024);
      // The free memory of the host, as Bun reports it
      jest.spyOn(process, 'availableMemory').mockReturnValue(os.totalmem());

      expect((await service.snapshot()).memory.available).toBe(
        64 * 1024 * 1024
      );
    });

    test('leaves a disk path that cannot be read out', async () => {
      configOverrides.HEALTH_CHECK_METRICS_DISK_PATHS = [
        path.join(os.tmpdir(), 'appweaver-missing-disk'),
        os.tmpdir()
      ];

      const { disks } = await service.snapshot();

      expect(disks.map((disk) => disk.path)).toEqual([
        path.resolve(os.tmpdir())
      ]);
    });

    test('adds the section of every source', async () => {
      define(
        metricsSource('Realtime', () => ({ connections: 3 }), {
          name: 'realtime'
        }),
        'Realtime'
      );
      define(
        metricsSource('Files', async () => ({ count: 2, bytes: 2048 }), {
          name: 'files'
        }),
        'Files'
      );

      const metrics = await service.snapshot();

      expect(metrics.sources).toEqual({
        realtime: { connections: 3 },
        files: { count: 2, bytes: 2048 }
      });
      expect(Value.Check(SystemMetricsSchema, metrics)).toBe(true);
    });

    test('collects a source again only once its interval passed', async () => {
      const slow = metricsSource('Files', () => ({ count: 1 }), {
        name: 'files',
        interval: 60_000
      });
      const fast = metricsSource('Realtime', () => ({ connections: 1 }), {
        name: 'realtime'
      });
      define(slow, 'Files');
      define(fast, 'Realtime');

      await service.snapshot();
      const metrics = await service.snapshot();

      expect(slow.collectMetrics).toHaveBeenCalledTimes(1);
      expect(fast.collectMetrics).toHaveBeenCalledTimes(2);
      expect(metrics.sources.files).toEqual({ count: 1 });
    });

    test('leaves a failing source out, warning once until it recovers', async () => {
      const warn = jest.spyOn(logger, 'warn').mockImplementation();
      const info = jest.spyOn(logger, 'info').mockImplementation();
      let failing = false;
      define(
        metricsSource(
          'Files',
          () => {
            if (failing) {
              throw new Error('database is down');
            }
            return { count: 1 };
          },
          { name: 'files' }
        ),
        'Files'
      );
      define(
        metricsSource('Realtime', () => ({ connections: 1 }), {
          name: 'realtime'
        }),
        'Realtime'
      );

      expect((await service.snapshot()).sources.files).toEqual({ count: 1 });
      expect(info).not.toHaveBeenCalled();

      failing = true;
      const first = await service.snapshot();
      await service.snapshot();

      expect(first.sources).toEqual({ realtime: { connections: 1 } });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        { source: 'files', message: 'database is down' },
        'System metrics collection failed'
      );

      failing = false;
      expect((await service.snapshot()).sources.files).toEqual({ count: 1 });
      expect(info).toHaveBeenCalledWith(
        { source: 'files' },
        'System metrics collected again'
      );
    });

    test('waits for a collection still running instead of starting another', async () => {
      let release!: (values: MetricsValues) => void;
      const source = metricsSource(
        'Files',
        () => new Promise<MetricsValues>((resolve) => (release = resolve)),
        { name: 'files' }
      );
      define(source, 'Files');

      const first = service.snapshot();
      const second = service.snapshot();
      await new Promise((resolve) => setImmediate(resolve));
      release({ count: 5 });

      expect((await first).sources.files).toEqual({ count: 5 });
      expect((await second).sources.files).toEqual({ count: 5 });
      expect(source.collectMetrics).toHaveBeenCalledTimes(1);
    });
  });

  describe('onReady', () => {
    test('samples nothing unless enabled', async () => {
      jest.useFakeTimers();
      const listener = jest.fn();
      service.onSample(listener);

      await service.onReady();
      jest.advanceTimersByTime(5000);

      expect(listener).not.toHaveBeenCalled();
    });

    test('samples at once and then every interval', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      configOverrides.HEALTH_CHECK_METRICS_SAMPLE_INTERVAL = 500;
      jest.useFakeTimers({ doNotFake: ['performance'] });
      const listener = jest.fn();
      service.onSample(listener);

      await service.onReady();
      // Ready twice, i.e. by a test, starts one sampling
      await service.onReady();
      expect(listener).toHaveBeenCalledTimes(1);

      jest.advanceTimersByTime(1000);

      expect(listener).toHaveBeenCalledTimes(3);
      expect(Value.Check(SystemMetricsSchema, listener.mock.calls[2][0])).toBe(
        true
      );
    });

    test('serves the latest sample while sampling', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      jest.useFakeTimers({ doNotFake: ['performance'] });
      const samples: unknown[] = [];
      service.onSample((sample) => samples.push(sample));

      await service.onReady();
      const first = await service.snapshot();
      jest.advanceTimersByTime(1000);
      const second = await service.snapshot();

      expect(first).toBe(samples[0]);
      expect(second).toBe(samples[1]);
      expect(second).not.toBe(first);
    });

    test('adds the sections of the sources as they are collected', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      jest.useFakeTimers({ doNotFake: ['performance'] });
      define(
        metricsSource('Files', async () => ({ count: 4 }), { name: 'files' }),
        'Files'
      );

      await service.onReady();
      // The first sample does not wait for the sources
      expect((await service.snapshot()).sources).toEqual({});

      await jest.advanceTimersByTimeAsync(1000);

      expect((await service.snapshot()).sources).toEqual({
        files: { count: 4 }
      });
    });

    test('reads a source answering at once with the sample itself', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      jest.useFakeTimers({ doNotFake: ['performance'] });
      let connections = 1;
      define(
        metricsSource('Sockets', () => ({ connections }), { name: 'sockets' }),
        'Sockets'
      );
      const samples: SystemMetrics[] = [];
      service.onSample((sample) => samples.push(sample));

      await service.onReady();
      connections = 2;
      jest.advanceTimersByTime(1000);

      expect(samples.map((sample) => sample.sources.sockets)).toEqual([
        { connections: 1 },
        { connections: 2 }
      ]);
    });

    test('keeps only the values a sample may hold', async () => {
      define(
        metricsSource(
          'Sockets',
          () =>
            ({
              open: 3,
              driver: 'ws',
              secure: true,
              last: null,
              ratio: NaN,
              rate: Infinity,
              nested: { a: 1 },
              list: [1, 2],
              at: new Date(),
              missing: undefined
            }) as unknown as MetricsValues,
          { name: 'sockets' }
        ),
        'Sockets'
      );
      define(
        metricsSource(
          'Jobs',
          async () => ({ waiting: 2, by: { queue: 1 } }) as never,
          { name: 'jobs' }
        ),
        'Jobs'
      );

      const metrics = await service.snapshot();

      expect(metrics.sources).toEqual({
        sockets: {
          open: 3,
          driver: 'ws',
          secure: true,
          last: null,
          ratio: null,
          rate: null
        },
        jobs: { waiting: 2 }
      });
      expect(Value.Check(SystemMetricsSchema, metrics)).toBe(true);
    });

    test('leaves a source answering no object out', async () => {
      const warn = jest.spyOn(logger, 'warn').mockImplementation();
      define(
        metricsSource('Sockets', () => [1, 2] as never, { name: 'sockets' }),
        'Sockets'
      );
      define(
        metricsSource('Jobs', async () => null as never, { name: 'jobs' }),
        'Jobs'
      );

      expect((await service.snapshot()).sources).toEqual({});
      expect(warn).toHaveBeenCalledWith(
        {
          source: 'sockets',
          message: 'The metrics of a source are an object of values'
        },
        'System metrics collection failed'
      );
      expect(warn).toHaveBeenCalledTimes(2);
    });

    test('leaves a source throwing at once out, and takes it back', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      jest.useFakeTimers({ doNotFake: ['performance'] });
      const warn = jest.spyOn(logger, 'warn').mockImplementation();
      let broken = true;
      define(
        metricsSource(
          'Sockets',
          () => {
            if (broken) {
              throw new Error('gateway closed');
            }
            return { connections: 3 };
          },
          { name: 'sockets' }
        ),
        'Sockets'
      );

      await service.onReady();
      jest.advanceTimersByTime(1000);
      expect((await service.snapshot()).sources).toEqual({});
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        { source: 'sockets', message: 'gateway closed' },
        'System metrics collection failed'
      );

      broken = false;
      jest.advanceTimersByTime(1000);
      expect((await service.snapshot()).sources).toEqual({
        sockets: { connections: 3 }
      });
    });

    test('stops listening', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      jest.useFakeTimers({ doNotFake: ['performance'] });
      const listener = jest.fn();
      const stop = service.onSample(listener);

      await service.onReady();
      stop();
      jest.advanceTimersByTime(3000);

      expect(listener).toHaveBeenCalledTimes(1);
    });

    test('keeps sampling when a listener fails', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      jest.useFakeTimers({ doNotFake: ['performance'] });
      const error = jest.spyOn(logger, 'error').mockImplementation();
      const listener = jest.fn(() => {
        throw new Error('stream closed');
      });
      service.onSample(listener);

      await service.onReady();
      jest.advanceTimersByTime(1000);

      expect(listener).toHaveBeenCalledTimes(2);
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'stream closed' }),
        'System metrics sampling failed'
      );
    });

    test('registers the metrics of the process with the instrumentation', async () => {
      const telemetry = recordTelemetry();

      try {
        await service.onReady();

        expect(
          (await telemetry.metric('process.memory.usage'))?.dataPoints[0].value
        ).toBeGreaterThan(0);
      } finally {
        await telemetry.stop();
      }
    });

    test('registers no metric of the process once its instrumentation is off', async () => {
      configOverrides.TELEMETRY_INSTRUMENTATIONS_PROCESS = false;
      const telemetry = recordTelemetry();

      try {
        await service.onReady();

        expect(await telemetry.metric('process.memory.usage')).toBeUndefined();
      } finally {
        await telemetry.stop();
      }
    });
  });

  describe('onShutdown', () => {
    test('stops sampling', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      jest.useFakeTimers({ doNotFake: ['performance'] });
      const listener = jest.fn();
      service.onSample(listener);
      await service.onReady();

      await service.onShutdown();
      jest.advanceTimersByTime(3000);

      expect(listener).toHaveBeenCalledTimes(1);
    });
  });
});
