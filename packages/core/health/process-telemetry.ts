import v8 from 'node:v8';
import {
  ObservableResult,
  telemetryEnabled,
  telemetryObservableGauge,
  telemetryObservableUpDownCounter
} from '@appweaver/common';
import { RuntimeProbe, RuntimeReading } from './runtime-probe';

/**
 * The milliseconds a reading is kept for, so the instruments of one collection report the same one. Well under the
 * shortest export interval, so every collection takes a reading of its own.
 */
const READING_TTL = 100;

let probe: RuntimeProbe | undefined;
let reading: RuntimeReading | undefined;
let readAt = 0;

/** What the process did since the previous collection, measured from the first collection on. */
function currentReading(): RuntimeReading {
  const now = performance.now();
  if (!reading || now - readAt >= READING_TTL) {
    probe ??= new RuntimeProbe();
    reading = probe.read();
    readAt = now;
  }
  return reading;
}

/** Reports nothing once the `process` instrumentation is turned off. */
function observing(
  observe: (result: ObservableResult) => void
): (result: ObservableResult) => void {
  return (result) => {
    if (telemetryEnabled('process')) {
      observe(result);
    }
  };
}

function eventLoopDelay(
  name: keyof RuntimeReading['eventLoopDelay'],
  description: string
) {
  return telemetryObservableGauge(
    `nodejs.eventloop.delay.${name}`,
    observing((result) =>
      result.observe(currentReading().eventLoopDelay[name] / 1000)
    ),
    { description, unit: 's' }
  );
}

function heapSpaces(
  name: string,
  description: string,
  size: (space: v8.HeapSpaceInfo) => number
) {
  return telemetryObservableUpDownCounter(
    name,
    observing((result) => {
      for (const space of v8.getHeapSpaceStatistics()) {
        result.observe(size(space), {
          'v8js.heap.space.name': space.space_name
        });
      }
    }),
    { description, unit: 'By' }
  );
}

const instruments = [
  telemetryObservableGauge(
    'process.cpu.utilization',
    observing((result) => {
      const { cpu } = currentReading();
      result.observe(cpu.user, { 'cpu.mode': 'user' });
      result.observe(cpu.system, { 'cpu.mode': 'system' });
    }),
    {
      description:
        'The share of the available cores the process used since the previous collection',
      unit: '1'
    }
  ),
  telemetryObservableUpDownCounter(
    'process.memory.usage',
    observing((result) => result.observe(process.memoryUsage.rss())),
    { description: 'The physical memory the process holds', unit: 'By' }
  ),
  telemetryObservableGauge(
    'process.uptime',
    observing((result) => result.observe(process.uptime())),
    { description: 'The time the process runs for', unit: 's' }
  ),
  telemetryObservableGauge(
    'nodejs.eventloop.utilization',
    observing((result) =>
      result.observe(currentReading().eventLoopUtilization)
    ),
    {
      description:
        'The share of the time the event loop was busy since the previous collection',
      unit: '1'
    }
  ),
  eventLoopDelay('mean', 'The mean delay of the event loop'),
  eventLoopDelay('p50', 'The median delay of the event loop'),
  eventLoopDelay('p99', 'The 99th percentile of the delay of the event loop'),
  eventLoopDelay('max', 'The maximum delay of the event loop'),
  heapSpaces(
    'v8js.memory.heap.used',
    'The memory in use of a space of the V8 heap',
    (space) => space.space_used_size
  ),
  heapSpaces(
    'v8js.memory.heap.limit',
    'The memory allocated to a space of the V8 heap',
    (space) => space.space_size
  )
];

/**
 * Creates the metrics of the process on the meter of the registered OpenTelemetry SDK: its CPU and memory, the event
 * loop and the V8 heap. They are read when the SDK collects them, so nothing is measured without one.
 */
export function registerProcessTelemetry(): void {
  for (const instrument of instruments) {
    instrument();
  }
}

/** Stops measuring the event loop for the metrics of the process, until their next collection. */
export function stopProcessTelemetry(): void {
  probe?.stop();
  probe = undefined;
  reading = undefined;
}
