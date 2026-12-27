import {
  appConfig,
  ContextError,
  createLogger,
  ErrorCode,
  isLifecycleDestroy,
  isLifecycleInit,
  isLifecycleReady,
  isLifecycleShutdown,
  isLifecycleTerminate,
  OnDestroy,
  OnInit,
  OnReady,
  OnShutdown,
  OnTerminate,
  isConstructor
} from '@appweaver/common';
import { context, inject, injectAllWhere, injectCreated } from '../context';
import { DefinitionEntry } from '../types/application-context';
import { HealthService } from '../health/health-service';

const logger = createLogger('app');

export abstract class LifecycleManager {
  private _initialized = false;

  /**
   * Initializes the services and sets the initialized state.
   * This method ensures that the initialization logic is executed only once. A hook failing fails it once every hook
   * settled, the state still set, so the destroy releases what the other services opened.
   *
   * @return A promise that resolves when all services have completed their initialization.
   */
  public async init(): Promise<void> {
    if (this._initialized) {
      return;
    }
    const services = injectAllWhere<OnInit>((def) =>
      isLifecycleInit(def.value)
    );
    const failures = await runHooks('onInit', services, (service) =>
      service.onInit()
    );
    this._initialized = true;
    throwFirst(failures);
  }

  /**
   * Tells the services that every service is initialized, i.e. so the server starts listening. The ready services are
   * created here, so a manager that is never ready, i.e. the seeder, never creates the server.
   *
   * @return A promise that resolves when all services are ready.
   */
  public async ready(): Promise<void> {
    const services = injectAllWhere<OnReady>((def) =>
      isLifecycleReady(def.value)
    );
    throwFirst(
      await runHooks('onReady', services, (service) => service.onReady())
    );

    // Not before every hook completed, since the server listens while the other
    // services still start
    inject(HealthService, false)?.setReady(true);
  }

  /**
   * Releases resources and cleans up any initialized services, a group of hooks after the other:
   *
   * 1. `onShutdown` of the services, which stop serving requests, so none of the requests in flight reaches a destroyed
   *    service, then of the drivers: the queue and the scheduler finish their running jobs, which still use everything.
   * 2. `onDestroy` of the services, then of the drivers, so the last writes of a service (i.e. the audit log) reach the
   *    queue or the database before they close.
   * 3. `onTerminate`, once the drivers are closed, so the telemetry recorded while stopping is still exported.
   *
   * Only the services already created are shut down and destroyed, since the others hold no resources.
   * A hook failing never keeps the other services or the drivers from being destroyed: the destroy fails once every
   * hook settled. A hook still running too long for `app.shutdownTimeout` is left behind and fails the destroy too: the
   * `onShutdown` hooks leave the last fifth of it, 2 seconds at most, to the groups after them.
   * It also sets the initialized state to false.
   *
   * @return A promise that resolves when all cleanup operations are completed.
   */
  public async destroy(): Promise<void> {
    // The readiness probes fail while the requests in flight complete
    injectCreated(HealthService)?.setReady(false);

    const timeout = appConfig.SHUTDOWN_TIMEOUT;
    const reserve = Math.min(timeout / 5, LAST_HOOKS_TIMEOUT);
    const deadline = Date.now() + timeout;
    const failures: HookFailure[] = [];
    const run = async <T extends object>(
      hook: string,
      services: T[],
      call: (service: T) => unknown
    ) => {
      const left =
        deadline - Date.now() - (hook === 'onShutdown' ? reserve : 0);
      failures.push(
        ...(await runHooks(
          hook,
          services,
          call,
          // A group left without time still gets some, i.e. to close the database
          timeout > 0 ? Math.max(left, reserve / 2) : undefined
        ))
      );
    };
    const [services, drivers] = groupDrivers(
      createdServices<OnShutdown>(isLifecycleShutdown)
    );
    await run('onShutdown', services, (service) => service.onShutdown());

    if (this._initialized) {
      await run('onShutdown', drivers, (driver) => driver.onShutdown());

      const destroyed = groupDrivers(
        createdServices<OnDestroy>(isLifecycleDestroy)
      );
      for (const group of destroyed) {
        await run('onDestroy', group, (service) => service.onDestroy());
      }
      await run(
        'onTerminate',
        createdServices<OnTerminate>(isLifecycleTerminate),
        (service) => service.onTerminate()
      );
      this._initialized = false;
    }
    throwFirst(failures);
  }
}

/** The most of `app.shutdownTimeout` kept for the hooks after the `onShutdown` ones. */
const LAST_HOOKS_TIMEOUT = 2_000;

/** A lifecycle hook of a service that failed. */
type HookFailure = { service: string; hook: string; error: unknown };

/**
 * Runs a lifecycle hook of every service at once, logging how long the hook of each one took, and waits for all of
 * them, so a failing hook never leaves another one running unawaited. A hook running longer than the timeout, when
 * there is one, fails and is left behind.
 */
async function runHooks<T extends object>(
  hook: string,
  services: T[],
  run: (service: T) => unknown,
  timeout?: number
): Promise<HookFailure[]> {
  const results = await Promise.allSettled(
    services.map(async (service) => {
      const start = performance.now();
      const { name } = service.constructor;
      await within(async () => run(service), timeout, `${hook} of ${name}`);
      logger.debug(
        {
          service: service.constructor.name,
          hook,
          durationMs: Math.round(performance.now() - start)
        },
        'Service lifecycle hook completed'
      );
    })
  );
  return results.flatMap((result, index) =>
    result.status === 'rejected'
      ? [
          {
            service: services[index].constructor.name,
            hook,
            error: result.reason
          }
        ]
      : []
  );
}

/** Waits for a hook, at most for the timeout. */
async function within(
  run: () => Promise<unknown>,
  timeout: number | undefined,
  hook: string
): Promise<void> {
  if (timeout === undefined) {
    await run();
    return;
  }
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ContextError(
            ErrorCode.ContextShutdownTimeout,
            `The ${hook} did not finish in time while the application stopped (app.shutdownTimeout)`,
            { hook }
          )
        ),
      timeout
    );
  });
  try {
    await Promise.race([run(), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** Throws the error of the first failed hook, after logging the others, which the caller never sees. */
function throwFirst(failures: HookFailure[]): void {
  for (const { service, hook, error } of failures.slice(1)) {
    logger.error(
      { err: error, service, hook },
      'Service lifecycle hook failed'
    );
  }
  if (failures.length > 0) {
    throw failures[0].error;
  }
}

/** Returns the created instances of the definitions matching a lifecycle check, without creating the other ones. */
function createdServices<T>(
  matches: (value: unknown) => boolean,
  selects: (def: DefinitionEntry) => boolean = () => true
): T[] {
  return context.definitions
    .filter(selects)
    .map((def) => def.value)
    .filter((value) => !isConstructor(value) && matches(value)) as T[];
}

/** Splits the services from the drivers, the providers of a contract, i.e. the queue or the database. */
function groupDrivers<T>(services: T[]): [services: T[], drivers: T[]] {
  const drivers = new Set(createdServices<T>(() => true, isDriver));
  return [
    services.filter((service) => !drivers.has(service)),
    services.filter((service) => drivers.has(service))
  ];
}

/** Whether a definition is the provider of a contract, i.e. the queue or the database. */
function isDriver(def: DefinitionEntry): boolean {
  return (
    typeof def.name === 'string' && context.modules.providers.has(def.name)
  );
}
