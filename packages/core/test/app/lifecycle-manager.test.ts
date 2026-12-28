import { configOverrides, LIFECYCLE } from '@appweaver/common';
import { LifecycleManager } from '../../app/lifecycle-manager';
import { context } from '../../context/context';
import { define, inject } from '../../context/dependency-injection';
import { HealthService } from '../../health/health-service';
import { resetContext } from '../fixtures/context-fixture';

const created: string[] = [];
const calls: string[] = [];

class Database {
  static [LIFECYCLE] = true;

  constructor() {
    created.push('Database');
  }

  public onInit() {
    calls.push('Database.onInit');
  }

  public onDestroy() {
    calls.push('Database.onDestroy');
  }
}

class Server {
  static [LIFECYCLE] = true;

  constructor() {
    created.push('Server');
  }

  public onReady() {
    calls.push('Server.onReady');
  }

  public onShutdown() {
    calls.push('Server.onShutdown');
  }
}

class Manager extends LifecycleManager {}

describe('lifecycle-manager', () => {
  beforeEach(() => {
    resetContext();
    created.length = 0;
    calls.length = 0;
    define(Database);
    define(Server);
  });

  afterAll(() => {
    resetContext();
  });

  describe('init / destroy', () => {
    test('never creates the services of a manager that is not ready', async () => {
      const manager = new Manager();

      await manager.init();
      await manager.destroy();

      expect(created).toEqual(['Database']);
      expect(calls).toEqual(['Database.onInit', 'Database.onDestroy']);
    });
  });

  describe('destroy', () => {
    test('destroys the services before the drivers they write to', async () => {
      class Queue {
        static [LIFECYCLE] = true;

        public closed = false;

        public async onDestroy() {
          await Promise.resolve();
          this.closed = true;
          calls.push('Queue.onDestroy');
        }
      }
      class Audit {
        static [LIFECYCLE] = true;

        public async onDestroy() {
          // A final flush, writing to the queue
          await new Promise((resolve) => setImmediate(resolve));
          calls.push(`Audit.onDestroy, queue closed: ${inject(Queue).closed}`);
        }
      }
      define(Queue, 'Queue');
      define(Audit);
      context.modules.providers.set('Queue', 'memory');
      const manager = new Manager();
      inject(Queue);
      inject(Audit);

      await manager.init();
      await manager.destroy();

      expect(calls).toEqual([
        'Database.onInit',
        'Database.onDestroy',
        'Audit.onDestroy, queue closed: false',
        'Queue.onDestroy'
      ]);
    });

    test('finishes the jobs of the drivers before any service or driver is destroyed', async () => {
      class Queue {
        static [LIFECYCLE] = true;

        public async onShutdown() {
          await new Promise((resolve) => setImmediate(resolve));
          calls.push(`Queue.onShutdown, storage closed: ${storage.closed}`);
        }
      }
      class Service {
        static [LIFECYCLE] = true;

        public async onShutdown() {
          calls.push('Service.onShutdown');
        }

        public onDestroy() {
          calls.push('Service.onDestroy');
        }
      }
      class Storage {
        static [LIFECYCLE] = true;

        public closed = false;

        public onDestroy() {
          this.closed = true;
          calls.push('Storage.onDestroy');
        }
      }
      define(Queue, 'Queue');
      define(Storage, 'Storage');
      define(Service);
      context.modules.providers.set('Queue', 'memory');
      context.modules.providers.set('Storage', 'filesystem');
      const manager = new Manager();
      inject(Queue);
      inject(Service);
      const storage = inject(Storage);

      await manager.init();
      calls.length = 0;
      await manager.destroy();

      expect(calls).toEqual([
        'Service.onShutdown',
        'Queue.onShutdown, storage closed: false',
        'Database.onDestroy',
        'Service.onDestroy',
        'Storage.onDestroy'
      ]);
    });

    describe('with a hook that never ends', () => {
      class Hung {
        static [LIFECYCLE] = true;

        public onShutdown() {
          return new Promise<void>(() => undefined);
        }
      }

      afterEach(() => {
        delete configOverrides.APP_SHUTDOWN_TIMEOUT;
      });

      test('leaves it behind after the shutdown timeout and destroys the others', async () => {
        configOverrides.APP_SHUTDOWN_TIMEOUT = '500ms';
        define(Hung);
        const manager = new Manager();
        inject(Hung);
        await manager.init();

        const start = performance.now();
        await expect(manager.destroy()).rejects.toMatchObject({
          code: 'CONTEXT_SHUTDOWN_TIMEOUT',
          details: { hook: 'onShutdown of Hung' }
        });
        // The hooks after it end within the timeout too
        expect(performance.now() - start).toBeLessThan(500);

        expect(calls).toContain('Database.onDestroy');
      });

      test('waits for it without a shutdown timeout', async () => {
        configOverrides.APP_SHUTDOWN_TIMEOUT = 0;
        define(Hung);
        const manager = new Manager();
        inject(Hung);
        await manager.init();

        const stopped = await Promise.race([
          manager.destroy().then(() => true),
          new Promise((resolve) => setTimeout(() => resolve(false), 100))
        ]);

        expect(stopped).toBe(false);
      });
    });

    test('terminates the services once the drivers finished their in-flight work', async () => {
      const exported: string[] = [];
      let stopped = false;
      class Queue {
        static [LIFECYCLE] = true;

        public async onDestroy() {
          // A job finishing on stop, recording its span
          await new Promise((resolve) => setImmediate(resolve));
          if (!stopped) {
            exported.push('process email');
          }
          calls.push('Queue.onDestroy');
        }
      }
      class Telemetry {
        static [LIFECYCLE] = true;

        public async onTerminate() {
          stopped = true;
          calls.push(`Telemetry.onTerminate, exported: ${exported.join()}`);
        }
      }
      define(Queue, 'Queue');
      define(Telemetry);
      context.modules.providers.set('Queue', 'memory');
      const manager = new Manager();
      inject(Queue);
      inject(Telemetry);

      await manager.init();
      await manager.destroy();

      expect(calls).toEqual([
        'Database.onInit',
        'Database.onDestroy',
        'Queue.onDestroy',
        'Telemetry.onTerminate, exported: process email'
      ]);
    });

    test('never terminates the services of a manager that is not initialized', async () => {
      class Telemetry {
        static [LIFECYCLE] = true;

        public onTerminate() {
          calls.push('Telemetry.onTerminate');
        }
      }
      define(Telemetry);
      inject(Telemetry);

      await new Manager().destroy();

      expect(calls).toEqual([]);
    });
  });

  describe('failing hooks', () => {
    class Failing {
      static [LIFECYCLE] = true;

      public async onInit() {
        throw new Error('init failed');
      }

      public async onDestroy() {
        calls.push('Failing.onDestroy');
        throw new Error('destroy failed');
      }
    }
    class Driver {
      static [LIFECYCLE] = true;

      public async onDestroy() {
        await new Promise((resolve) => setImmediate(resolve));
        calls.push('Driver.onDestroy');
      }
    }

    beforeEach(() => {
      define(Failing);
      define(Driver, 'Memory');
      context.modules.providers.set('Memory', 'memory');
    });

    afterEach(() => {
      context.modules.providers.delete('Memory');
    });

    test('destroys the services that initialized when another one failed', async () => {
      const manager = new Manager();
      inject('Memory');

      await expect(manager.init()).rejects.toThrow('init failed');
      expect(calls).toEqual(['Database.onInit']);

      await expect(manager.destroy()).rejects.toThrow('destroy failed');
      expect(calls).toEqual([
        'Database.onInit',
        'Database.onDestroy',
        'Failing.onDestroy',
        'Driver.onDestroy'
      ]);
    });

    test('destroys the drivers and fails once every hook settled', async () => {
      class AlsoFailing {
        static [LIFECYCLE] = true;

        public async onDestroy() {
          throw new Error('second destroy failed');
        }
      }
      define(AlsoFailing);
      const manager = new Manager();
      inject('Memory');
      inject(AlsoFailing);
      await manager.init().catch(() => undefined);

      await expect(manager.destroy()).rejects.toThrow('destroy failed');

      expect(calls).toContain('Driver.onDestroy');
      // Destroyed once only, the next destroy has nothing left to do
      await expect(manager.destroy()).resolves.toBeUndefined();
    });

    test('fails the ready once every ready hook settled', async () => {
      const ready: string[] = [];
      define(
        {
          [LIFECYCLE]: true,
          onReady: async () => {
            throw new Error('ready failed');
          }
        },
        'FailingReady'
      );
      define(
        {
          [LIFECYCLE]: true,
          onReady: async () => {
            await new Promise((resolve) => setImmediate(resolve));
            ready.push('slow');
          }
        },
        'SlowReady'
      );
      const manager = new Manager();

      await expect(manager.ready()).rejects.toThrow('ready failed');
      expect(ready).toEqual(['slow']);
    });
  });

  describe('ready', () => {
    test('creates the ready services, and shuts them down before the destroy', async () => {
      const manager = new Manager();

      await manager.init();
      await manager.ready();
      await manager.destroy();

      expect(created).toEqual(['Database', 'Server']);
      expect(calls).toEqual([
        'Database.onInit',
        'Server.onReady',
        'Server.onShutdown',
        'Database.onDestroy'
      ]);
    });

    test('reports the application as ready once every service is ready, until its shutdown', async () => {
      const readiness: string[] = [];
      const health = new HealthService();
      const record = async (step: string) =>
        readiness.push(`${step}: ${await health.checkReadiness()}`);

      /** A service still starting while the server listens. */
      class Worker {
        static [LIFECYCLE] = true;

        public onReady() {
          return record('onReady');
        }

        public onShutdown() {
          return record('onShutdown');
        }
      }

      define(health, HealthService);
      define(Worker);
      const manager = new Manager();

      await manager.init();
      await manager.ready();
      await record('ready');
      await manager.destroy();

      expect(readiness).toEqual([
        'onReady: false',
        'ready: true',
        'onShutdown: false'
      ]);
    });

    test('sets no readiness without the health service', async () => {
      const manager = new Manager();

      await manager.init();
      await expect(manager.ready()).resolves.toBeUndefined();
      await expect(manager.destroy()).resolves.toBeUndefined();
    });
  });
});
