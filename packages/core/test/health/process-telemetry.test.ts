import { configOverrides } from '@appweaver/common';
import { recordTelemetry, TelemetryRecorder } from '@appweaver/testing';
import {
  registerProcessTelemetry,
  stopProcessTelemetry
} from '../../health/process-telemetry';

describe('process-telemetry', () => {
  let telemetry: TelemetryRecorder | undefined;

  afterEach(async () => {
    await telemetry?.stop();
    telemetry = undefined;
    stopProcessTelemetry();
    delete configOverrides.TELEMETRY_INSTRUMENTATIONS_PROCESS;
  });

  describe('registerProcessTelemetry', () => {
    test('reports the CPU, the memory and the uptime of the process', async () => {
      telemetry = recordTelemetry();
      registerProcessTelemetry();

      const cpu = await telemetry.metric('process.cpu.utilization');
      const memory = await telemetry.metric('process.memory.usage');
      const uptime = await telemetry.metric('process.uptime');

      expect(cpu?.descriptor.unit).toBe('1');
      expect(
        cpu?.dataPoints.map((point) => point.attributes['cpu.mode']).sort()
      ).toEqual(['system', 'user']);
      for (const point of cpu?.dataPoints ?? []) {
        expect(point.value).toBeGreaterThanOrEqual(0);
        expect(point.value).toBeLessThanOrEqual(1);
      }
      expect(memory?.descriptor.unit).toBe('By');
      expect(memory?.dataPoints[0].value).toBeGreaterThan(0);
      expect(uptime?.dataPoints[0].value).toBeGreaterThan(0);
    });

    test('reports the utilization and the delay of the event loop in seconds', async () => {
      telemetry = recordTelemetry();
      registerProcessTelemetry();

      const utilization = await telemetry.metric(
        'nodejs.eventloop.utilization'
      );
      expect(utilization?.dataPoints[0].value).toBeGreaterThanOrEqual(0);
      expect(utilization?.dataPoints[0].value).toBeLessThanOrEqual(1);

      for (const name of ['mean', 'p50', 'p99', 'max']) {
        const delay = await telemetry.metric(`nodejs.eventloop.delay.${name}`);

        expect(delay?.descriptor.unit).toBe('s');
        expect(delay?.dataPoints[0].value).toBeGreaterThanOrEqual(0);
        expect(delay?.dataPoints[0].value).toBeLessThan(1);
      }
    });

    test('reports the spaces of the V8 heap', async () => {
      telemetry = recordTelemetry();
      registerProcessTelemetry();

      const used = await telemetry.metric('v8js.memory.heap.used');
      const limit = await telemetry.metric('v8js.memory.heap.limit');

      const spaces = used?.dataPoints.map(
        (point) => point.attributes['v8js.heap.space.name']
      );
      expect(spaces).toContain('old_space');
      expect(limit?.dataPoints).toHaveLength(spaces!.length);
      expect(
        used!.dataPoints.reduce((sum, point) => sum + Number(point.value), 0)
      ).toBeGreaterThan(0);
    });

    test('reports the same reading to the instruments of a collection', async () => {
      telemetry = recordTelemetry();
      registerProcessTelemetry();

      const first = await telemetry.metric('nodejs.eventloop.utilization');
      const second = await telemetry.metric('nodejs.eventloop.utilization');

      expect(second?.dataPoints[0].value).toBe(first?.dataPoints[0].value);
    });

    test('reports nothing once the instrumentation is turned off', async () => {
      telemetry = recordTelemetry();
      registerProcessTelemetry();
      configOverrides.TELEMETRY_INSTRUMENTATIONS_PROCESS = false;

      expect(
        (await telemetry.metric('process.memory.usage'))?.dataPoints ?? []
      ).toEqual([]);
    });
  });
});
