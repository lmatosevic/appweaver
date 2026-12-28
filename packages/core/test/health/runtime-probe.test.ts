import { RuntimeProbe } from '../../health/runtime-probe';

/** Keeps the event loop busy for a while. */
function spin(milliseconds: number): void {
  const end = performance.now() + milliseconds;
  while (performance.now() < end) {
    Math.sqrt(Math.random());
  }
}

describe('runtime-probe', () => {
  let probe: RuntimeProbe;

  beforeEach(() => {
    probe = new RuntimeProbe();
  });

  afterEach(() => {
    probe.stop();
  });

  describe('read', () => {
    test('covers the life of the process on its first reading', () => {
      const reading = probe.read();

      for (const value of [
        reading.cpu.user,
        reading.cpu.system,
        reading.hostCpu,
        reading.eventLoopUtilization
      ]) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
      expect(reading.cpu.user).toBeGreaterThan(0);
      // Nothing measured the delay of the event loop yet
      expect(reading.eventLoopDelay).toEqual({
        mean: 0,
        p50: 0,
        p99: 0,
        max: 0
      });
    });

    test('measures the CPU used since the previous reading', () => {
      probe.read();

      spin(50);
      const busy = probe.read();

      expect(busy.cpu.user + busy.cpu.system).toBeGreaterThan(0);
      expect(busy.eventLoopUtilization).toBeGreaterThan(0);
    });

    test('measures the delay of the event loop without its resolution', async () => {
      probe.read();

      // The timers of the delay run late by the time the loop is kept busy
      await new Promise((resolve) => setTimeout(resolve, 50));
      spin(80);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const { eventLoopDelay } = probe.read();

      expect(eventLoopDelay.max).toBeGreaterThan(20);
      expect(eventLoopDelay.max).toBeLessThan(1000);
      expect(eventLoopDelay.mean).toBeLessThanOrEqual(eventLoopDelay.max);
      expect(eventLoopDelay.p50).toBeLessThanOrEqual(eventLoopDelay.p99);
      expect(eventLoopDelay.p99).toBeLessThanOrEqual(eventLoopDelay.max);
    });

    test('keeps the measurements of a runtime measuring the delay alone', async () => {
      probe.stop();
      Object.defineProperty(process.versions, 'bun', {
        value: '1.4.5',
        configurable: true
      });
      try {
        probe = new RuntimeProbe();
      } finally {
        delete (process.versions as Record<string, string>).bun;
      }
      probe.read();

      await new Promise((resolve) => setTimeout(resolve, 100));

      // The resolution Node measures with the delay is not taken off
      expect(probe.read().eventLoopDelay.mean).toBeGreaterThan(15);
    });

    test('reports no host CPU when its times did not move', () => {
      probe.read();
      const os = jest.requireActual('node:os');
      const cpus = jest.spyOn(os, 'cpus').mockReturnValue(os.cpus());

      // The same times twice
      probe.read();
      const reading = probe.read();
      cpus.mockRestore();

      expect(reading.hostCpu).toBe(0);
    });
  });

  describe('stop', () => {
    test('stops measuring the delay of the event loop', async () => {
      probe.read();
      probe.stop();

      await new Promise((resolve) => setTimeout(resolve, 60));

      expect(probe.read().eventLoopDelay.max).toBe(0);
    });
  });
});
