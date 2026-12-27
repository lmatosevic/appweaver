import os from 'node:os';
import {
  EventLoopUtilization,
  IntervalHistogram,
  monitorEventLoopDelay,
  performance
} from 'node:perf_hooks';

/** The milliseconds between two measurements of the event loop delay. */
const DELAY_RESOLUTION = 20;

/** What the process and its host did between two readings of a {@link RuntimeProbe}. */
export type RuntimeReading = {
  /** The share of the cores the process may use it spent in user and in system code, from 0 to 1 */
  cpu: { user: number; system: number };
  /** The share of the cores of the host in use, from 0 to 1 */
  hostCpu: number;
  /** The share of the time the event loop was busy, from 0 to 1 */
  eventLoopUtilization: number;
  /** The delay of the event loop, in milliseconds */
  eventLoopDelay: { mean: number; p50: number; p99: number; max: number };
};

/** The CPU times of the host: the idle time and the whole of it, in milliseconds. */
type HostCpuTimes = { idle: number; total: number };

/**
 * Measures what only a difference tells: the CPU the process and its host used, and how busy and how late the event
 * loop was, each between two readings. The first reading covers the life of the process.
 */
export class RuntimeProbe {
  /** @internal */
  private _time = performance.now() - process.uptime() * 1000;
  /** @internal */
  private _cpu: NodeJS.CpuUsage = { user: 0, system: 0 };
  /** @internal */
  private _hostCpu: HostCpuTimes = { idle: 0, total: 0 };
  /** @internal */
  private _utilization?: EventLoopUtilization;
  /** @internal */
  private readonly _delay: IntervalHistogram = monitorEventLoopDelay({
    resolution: DELAY_RESOLUTION
  });
  /**
   * What a measurement holds beside the delay: Node measures the time between two timers, so their resolution too,
   * Bun the delay alone.
   *
   * @internal
   */
  private readonly _delayOffset: number = process.versions.bun
    ? 0
    : DELAY_RESOLUTION;

  constructor() {
    this._delay.enable();
  }

  /**
   * Reads what happened since the previous reading, and starts the next one.
   *
   * @return {RuntimeReading} The reading.
   */
  public read(): RuntimeReading {
    const time = performance.now();
    const cpu = process.cpuUsage();
    const hostCpu = hostCpuTimes();
    const utilization = performance.eventLoopUtilization();

    // The CPU times are in microseconds, of every core the process ran on
    const elapsed =
      Math.max(time - this._time, 1) * 1000 * os.availableParallelism();
    const hostElapsed = hostCpu.total - this._hostCpu.total;
    const reading: RuntimeReading = {
      cpu: {
        user: ratio((cpu.user - this._cpu.user) / elapsed),
        system: ratio((cpu.system - this._cpu.system) / elapsed)
      },
      hostCpu:
        hostElapsed > 0
          ? ratio(1 - (hostCpu.idle - this._hostCpu.idle) / hostElapsed)
          : 0,
      eventLoopUtilization: ratio(
        (this._utilization
          ? performance.eventLoopUtilization(utilization, this._utilization)
          : utilization
        ).utilization
      ),
      eventLoopDelay: this.delay()
    };

    this._time = time;
    this._cpu = cpu;
    this._hostCpu = hostCpu;
    this._utilization = utilization;
    this._delay.reset();

    return reading;
  }

  /** Stops measuring the delay of the event loop. */
  public stop(): void {
    this._delay.disable();
  }

  /** @internal */
  private delay(): RuntimeReading['eventLoopDelay'] {
    // An empty histogram has no mean, and percentiles of its bounds
    if (this._delay.count === 0) {
      return { mean: 0, p50: 0, p99: 0, max: 0 };
    }
    const late = (nanoseconds: number) =>
      Math.max(nanoseconds / 1e6 - this._delayOffset, 0);
    // A percentile is the upper bound of its bucket, which may pass the highest measurement
    const max = late(this._delay.max);
    return {
      mean: late(this._delay.mean),
      p50: Math.min(late(this._delay.percentile(50)), max),
      p99: Math.min(late(this._delay.percentile(99)), max),
      max
    };
  }
}

function hostCpuTimes(): HostCpuTimes {
  const times: HostCpuTimes = { idle: 0, total: 0 };
  for (const { times: core } of os.cpus()) {
    times.idle += core.idle;
    times.total += core.user + core.nice + core.sys + core.idle + core.irq;
  }
  return times;
}

function ratio(value: number): number {
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;
}
