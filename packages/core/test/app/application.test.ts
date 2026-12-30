import { configOverrides, createLogger, LIFECYCLE } from '@appweaver/common';
import { define } from '../../context/dependency-injection';
import { Application } from '../../app/application';
import { HealthService } from '../../health/health-service';
import { resetContext } from '../fixtures/context-fixture';

describe('application', () => {
  const events = [
    'SIGTERM',
    'SIGINT',
    'unhandledRejection',
    'uncaughtException'
  ] as const;

  let calls: string[];
  let onReady: jest.Mock;

  const listenerCounts = () =>
    events.map((event) => process.listenerCount(event));

  beforeEach(() => {
    resetContext();
    // Starting freezes the context, which the fixture has to reset afterward
    jest.spyOn(Object, 'freeze').mockImplementation((value: any) => value);

    calls = [];
    onReady = jest.fn();

    // Serves the requests like the HTTP server does
    define(
      {
        [LIFECYCLE]: true,
        onReady,
        onShutdown: async () => {
          calls.push('server.close');
        }
      },
      'HttpServer'
    );
    define({
      [LIFECYCLE]: true,
      onInit: async () => undefined,
      onDestroy: async () => {
        calls.push('service.onDestroy');
      }
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    resetContext();
  });

  describe('start', () => {
    test('adds the process handlers once per start', async () => {
      const before = listenerCounts();
      const app = new Application();

      await app.start();

      expect(listenerCounts()).toEqual(before.map((count) => count + 1));
      await app.stop();
    });

    test('tells the services it is ready', async () => {
      const app = new Application();

      await app.start();

      expect(onReady).toHaveBeenCalledWith();
      await app.stop();
    });

    test('stops what started when a service fails to get ready', async () => {
      const before = listenerCounts();
      onReady.mockRejectedValue(new Error('port in use'));
      const app = new Application();

      await expect(app.start()).rejects.toThrow('port in use');

      expect(calls).toEqual(['server.close', 'service.onDestroy']);
      expect(listenerCounts()).toEqual(before);
    });

    test('stops what started when a service fails to initialize', async () => {
      define(
        {
          [LIFECYCLE]: true,
          onInit: async () => {
            throw new Error('no database');
          }
        },
        'FailingService'
      );
      const app = new Application();

      await expect(app.start()).rejects.toThrow('no database');

      expect(calls).toEqual(['server.close', 'service.onDestroy']);
    });

    test('rejects with the error of the start when the stop fails too', async () => {
      onReady.mockRejectedValue(new Error('port in use'));
      define(
        {
          [LIFECYCLE]: true,
          onInit: async () => undefined,
          onDestroy: async () => {
            throw new Error('still busy');
          }
        },
        'BusyService'
      );
      const app = new Application();

      await expect(app.start()).rejects.toThrow('port in use');
    });
  });

  describe('stop', () => {
    test('removes the process handlers added on start', async () => {
      const before = listenerCounts();
      const app = new Application();

      await app.start();
      await app.stop();
      await app.start();
      await app.stop();

      expect(listenerCounts()).toEqual(before);
    });

    describe('on a signal', () => {
      /** Starts the application and returns the handler it added for SIGTERM. */
      const startHandler = async () => {
        await new Application().start();
        return process.listeners('SIGTERM').at(-1) as () => Promise<void>;
      };

      test('exits once the application stopped', async () => {
        const exit = jest
          .spyOn(process, 'exit')
          .mockImplementation(() => undefined as never);

        await (
          await startHandler()
        )();

        expect(calls).toEqual(['server.close', 'service.onDestroy']);
        expect(exit).toHaveBeenCalledWith(0);
        expect(exit).not.toHaveBeenCalledWith(1);
      });

      test('exits with a failure when the stop fails', async () => {
        define(
          {
            [LIFECYCLE]: true,
            onInit: async () => undefined,
            onDestroy: async () => {
              throw new Error('destroy failed');
            }
          },
          'FailingService'
        );
        const exit = jest
          .spyOn(process, 'exit')
          .mockImplementation(() => undefined as never);

        await (
          await startHandler()
        )();

        expect(calls).toEqual(['server.close', 'service.onDestroy']);
        expect(exit).toHaveBeenCalledWith(1);
      });

      describe('with app.shutdownDelay', () => {
        let ready: boolean;

        beforeEach(() => {
          ready = false;
          define(
            {
              setReady: (value: boolean) => {
                ready = value;
              },
              checkReadiness: async () => ready
            },
            HealthService
          );
          jest
            .spyOn(process, 'exit')
            .mockImplementation(() => undefined as never);
        });

        afterEach(() => {
          delete configOverrides.APP_SHUTDOWN_DELAY;
        });

        test('keeps serving for the delay, its readiness failing already', async () => {
          configOverrides.APP_SHUTDOWN_DELAY = 60;
          const handler = await startHandler();

          const stopped = handler();
          await new Promise((resolve) => setTimeout(resolve, 20));

          expect(ready).toBe(false);
          expect(calls).toEqual([]);

          await stopped;

          expect(calls).toEqual(['server.close', 'service.onDestroy']);
          expect(process.exit).toHaveBeenCalledWith(0);
        });

        test('stops at once on a second signal', async () => {
          configOverrides.APP_SHUTDOWN_DELAY = 60_000;
          const handler = await startHandler();

          const stopped = handler();
          await new Promise((resolve) => setTimeout(resolve, 20));
          await handler();
          await stopped;

          expect(calls).toEqual(['server.close', 'service.onDestroy']);
          expect(process.exit).toHaveBeenCalledTimes(1);
        });

        test('stops at once when the application never got ready', async () => {
          configOverrides.APP_SHUTDOWN_DELAY = 60_000;
          const handler = await startHandler();
          ready = false;

          await handler();

          expect(calls).toEqual(['server.close', 'service.onDestroy']);
        });
      });
    });

    test('keeps stopping after a rejection nobody awaits', async () => {
      const error = jest
        .spyOn(createLogger('app'), 'error')
        .mockImplementation();
      const listeners = process.listenerCount('unhandledRejection');
      let during = 0;
      define(
        {
          [LIFECYCLE]: true,
          onShutdown: async () => {
            during = process.listenerCount('unhandledRejection');
            process.listeners('unhandledRejection').at(-1)!(
              new Error('stray'),
              Promise.resolve()
            );
          }
        },
        'StrayService'
      );
      const app = new Application();
      await app.start();

      await app.stop();

      expect(during).toBe(listeners + 1);
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'stray' }),
        'Unhandled rejection while stopping application'
      );
      expect(process.listenerCount('unhandledRejection')).toBe(listeners);
    });

    test('shuts the server down before destroying the services', async () => {
      const app = new Application();

      await app.start();
      await app.stop();

      expect(calls).toEqual(['server.close', 'service.onDestroy']);
    });
  });
});
