import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import {
  createLogger,
  errorMessage,
  IMetricsSource,
  isMetricsSource,
  isPlainObject,
  LIFECYCLE,
  MetricsValues,
  OnReady,
  OnShutdown,
  telemetryEnabled,
  uncapitalize
} from '@appweaver/common';
import { injectAllWhere } from '../context';
import { filesystemUsage } from '../utils/filesystem-util';
import { healthMetricsConfig } from './health-config';
import { DiskMetrics, SystemMetrics } from './metrics-schema';
import { registerProcessTelemetry } from './process-telemetry';
import { RuntimeProbe } from './runtime-probe';

const logger = createLogger('health');

/** The milliseconds between two readings of the disks. */
const DISK_INTERVAL = 10_000;

/** The size the V8 heap may grow to, set when the process starts. Read once: Bun takes over a millisecond for it. */
const HEAP_LIMIT = v8.getHeapStatistics().heap_size_limit;

export type MetricsSourceInstance = {
  name: string;
  value: IMetricsSource;
  interval: number;
};

/** A value collected in the background, kept until it is collected again. */
type Collected<T> = {
  at?: number;
  value?: T;
  pending?: Promise<void>;
  failed?: boolean;
};

/**
 * The system metrics of the instance: the CPU and the memory of the process and of its host, the event loop, the
 * disks, and the sections of the metrics sources (`IMetricsSource`) of the modules and of the application. With
 * `healthCheck.metrics.enabled` they are sampled every `healthCheck.metrics.sampleInterval`, for the `/health/metrics`
 * route and the listeners of the samples.
 */
export class SystemMetricsService implements OnReady, OnShutdown {
  static [LIFECYCLE] = true;

  /** The ID of the instance among the ones of the application, the key of its `health.metrics` stream. */
  public readonly instanceId: string = `${os.hostname()}-${process.pid}`;

  /** @internal */
  private _probe?: RuntimeProbe;
  /** @internal */
  private _timer?: NodeJS.Timeout;
  /** @internal */
  private _latest?: SystemMetrics;
  /** @internal */
  private readonly _listeners = new Set<(sample: SystemMetrics) => void>();
  /** @internal */
  private readonly _disks: Collected<DiskMetrics[]> = {};
  /** @internal */
  private readonly _sources = new Map<string, Collected<MetricsValues>>();

  public async onReady(): Promise<void> {
    if (telemetryEnabled('process')) {
      registerProcessTelemetry();
    }
    if (!healthMetricsConfig.ENABLED || this._timer) {
      return;
    }
    this.sample();
    this._timer = setInterval(
      () => this.sample(),
      healthMetricsConfig.SAMPLE_INTERVAL
    );
    // The sampling alone never keeps the process running
    this._timer.unref();
  }

  public async onShutdown(): Promise<void> {
    clearInterval(this._timer);
    this._timer = undefined;
    this._latest = undefined;
    this._probe?.stop();
    this._probe = undefined;
  }

  /**
   * Returns the system metrics of the instance: the latest sample while they are sampled, otherwise measured now,
   * since the previous call.
   *
   * @return {Promise<SystemMetrics>} The metrics.
   */
  public async snapshot(): Promise<SystemMetrics> {
    if (this._timer && this._latest) {
      return this._latest;
    }
    await Promise.all(this.collect());
    return this.read();
  }

  /**
   * Listens to the samples, taken every `healthCheck.metrics.sampleInterval` while `healthCheck.metrics.enabled`.
   *
   * @param {Function} listener - Receives every sample.
   * @return {Function} Stops listening.
   */
  public onSample(listener: (sample: SystemMetrics) => void): () => void {
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  /**
   * Retrieves the instances implementing the metrics source functionality, each once, with the name of its section
   * and the milliseconds between two of its collections.
   *
   * @return {MetricsSourceInstance[]} The sources.
   */
  public metricsSources(): MetricsSourceInstance[] {
    const instances = injectAllWhere<IMetricsSource>((def) =>
      isMetricsSource(def.value)
    );
    return Array.from(
      new Map(
        instances.map((value) => {
          const config = value.metricsSourceConfig?.();
          const name = config?.name || uncapitalize(value.constructor.name);
          return [name, { name, value, interval: config?.interval ?? 0 }];
        })
      ).values()
    );
  }

  /** @internal */
  private sample(): void {
    try {
      // Collected in the background, so a slow source never delays a sample
      void Promise.all(this.collect());
      const sample = this.read();
      this._latest = sample;
      for (const listener of this._listeners) {
        listener(sample);
      }
    } catch (e) {
      logger.error(e, 'System metrics sampling failed');
    }
  }

  /**
   * Starts collecting the disks and the sources that are due, and returns the collections still running.
   *
   * @internal
   */
  private collect(): Promise<void>[] {
    const pending = [
      this.refresh(this._disks, DISK_INTERVAL, 'disks', () => this.disks())
    ];
    for (const { name, value, interval } of this.metricsSources()) {
      let state = this._sources.get(name);
      if (!state) {
        state = {};
        this._sources.set(name, state);
      }
      pending.push(
        this.refresh(state, interval, name, () => {
          const values = value.collectMetrics();
          return values instanceof Promise
            ? values.then(flatValues)
            : flatValues(values);
        })
      );
    }
    return pending.filter((promise) => promise !== undefined);
  }

  /**
   * Collects a value again once its interval passed, keeping the previous one meanwhile, and returns the collection
   * when it is still running. A failed collection drops the value, logged once until it succeeds again.
   *
   * @internal
   */
  private refresh<T>(
    state: Collected<T>,
    interval: number,
    name: string,
    collect: () => T | Promise<T>
  ): Promise<void> | undefined {
    if (state.pending) {
      return state.pending;
    }
    const now = performance.now();
    if (state.at !== undefined && now - state.at < interval) {
      return undefined;
    }
    state.at = now;
    const collected = (value: T) => {
      state.value = value;
      if (state.failed) {
        logger.info({ source: name }, 'System metrics collected again');
      }
      state.failed = false;
    };
    const failed = (error: unknown) => {
      state.value = undefined;
      if (!state.failed) {
        logger.warn(
          { source: name, message: errorMessage(error) },
          'System metrics collection failed'
        );
      }
      state.failed = true;
    };

    let result: T | Promise<T>;
    try {
      result = collect();
    } catch (e) {
      failed(e);
      return undefined;
    }
    // A value answered at once is part of the sample being taken
    if (!(result instanceof Promise)) {
      collected(result);
      return undefined;
    }
    state.pending = result.then(collected, failed).finally(() => {
      state.pending = undefined;
    });
    return state.pending;
  }

  /** @internal */
  private async disks(): Promise<DiskMetrics[]> {
    const disks: DiskMetrics[] = [];
    for (const diskPath of healthMetricsConfig.DISK_PATHS) {
      const resolved = path.resolve(diskPath);
      try {
        disks.push({ path: resolved, ...(await filesystemUsage(resolved)) });
      } catch (e) {
        // A path that is missing leaves the other ones reported
        logger.debug(
          { path: resolved, message: errorMessage(e) },
          'Disk usage not read'
        );
      }
    }
    return disks;
  }

  /** @internal */
  private read(): SystemMetrics {
    this._probe ??= new RuntimeProbe();
    const reading = this._probe.read();
    const memory = process.memoryUsage();
    const hostTotal = os.totalmem();
    // Zero without a limit, and the memory of the host or more where the container has none
    const constrained = process.constrainedMemory();
    const limit =
      constrained > 0 && constrained < hostTotal ? constrained : hostTotal;

    const sources: SystemMetrics['sources'] = {};
    for (const [name, { value }] of this._sources) {
      if (value) {
        sources[name] = value;
      }
    }

    return {
      timestamp: new Date().toISOString(),
      instance: {
        id: this.instanceId,
        hostname: os.hostname(),
        pid: process.pid,
        uptime: round(process.uptime(), 3),
        nodeVersion: process.version
      },
      cpu: {
        cores: os.availableParallelism(),
        process: round(reading.cpu.user + reading.cpu.system),
        host: round(reading.hostCpu),
        loadAverage: os.loadavg().map((load) => round(load, 2))
      },
      memory: {
        rss: memory.rss,
        heapUsed: memory.heapUsed,
        heapTotal: memory.heapTotal,
        heapLimit: HEAP_LIMIT,
        external: memory.external,
        arrayBuffers: memory.arrayBuffers,
        limit,
        // Bun reports the free memory of the host, whatever the limit
        available: Math.min(process.availableMemory(), limit),
        hostTotal,
        hostFree: os.freemem()
      },
      eventLoop: {
        utilization: round(reading.eventLoopUtilization),
        delay: {
          mean: round(reading.eventLoopDelay.mean, 3),
          p50: round(reading.eventLoopDelay.p50, 3),
          p99: round(reading.eventLoopDelay.p99, 3),
          max: round(reading.eventLoopDelay.max, 3)
        }
      },
      disks: this._disks.value ?? [],
      sources
    };
  }
}

/**
 * Keeps the values a sample may hold, so a source answering anything else never fails the samples: the numbers
 * (a number that is none as null), strings, booleans and nulls.
 */
function flatValues(values: MetricsValues): MetricsValues {
  if (!isPlainObject(values)) {
    throw new TypeError('The metrics of a source are an object of values');
  }
  const flat: MetricsValues = {};
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === 'number') {
      flat[name] = Number.isFinite(value) ? value : null;
    } else if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean'
    ) {
      flat[name] = value;
    }
  }
  return flat;
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
