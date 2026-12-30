import { appConfig, createLogger } from '@appweaver/common';
import { context, injectCreated } from '../context';
import { HealthService } from '../health/health-service';
import { checkModuleConfig } from './discover-modules';
import { LifecycleManager } from './lifecycle-manager';

const logger = createLogger('app');

/**
 * Represents an application that manages the lifecycle of all defined services, the HTTP server among them when the
 * `@appweaver/web` module is enabled.
 */
export class Application extends LifecycleManager {
  private _started = false;
  /** The process handlers added on start, removed again on stop */
  private _processHandlers: [string, (...args: any[]) => void][] = [];
  /** Ends the wait of `app.shutdownDelay`, while the application is in it */
  private _endShutdownDelay?: () => void;

  /**
   * Starts the application by calling the onInit lifecycle methods of the services implementing the `OnInit`
   * interface, then the onReady methods of the `OnReady` ones, i.e. the server of `@appweaver/web` listening for
   * requests. It logs the start with the environment and the version of the application, and once every service is
   * ready, that the application started with the duration of the start. The application context is frozen after the
   * initialization to prevent further changes. A start that fails stops the application before it rejects, so the
   * services that did start release what they opened.
   *
   * @return {Promise<void>} A promise that resolves once the application is started.
   * @throws The error of the service that failed to initialize or to get ready.
   */
  public async start(): Promise<void> {
    if (this._started) {
      logger.warn('Trying to start already started application.');
      return;
    }

    logger.info(
      { version: appConfig.VERSION, env: appConfig.ENV },
      'Starting application'
    );

    checkModuleConfig();

    this._started = true;
    const start = performance.now();

    try {
      await this.init();

      Object.freeze(context);

      this.addProcessHandlers();

      await this.ready();
    } catch (e) {
      // What the services opened before one failed is released, i.e. their connections, timers and locks, so the
      // caller exits, or starts again, with nothing left behind
      try {
        await this.stop();
      } catch (error) {
        logger.error(error, 'Error while trying to stop application');
      }
      throw e;
    }

    logger.info(
      { durationMs: Math.round(performance.now() - start) },
      'Application started'
    );
  }

  /**
   * Stops the server by closing all active connections and releasing resources by calling onDestroy lifecycle
   * methods for services that implement the `OnDestroy` interface.
   * This method should be called to gracefully shut down the server.
   *
   * @return {Promise<void>} A promise that resolves when the server has been successfully stopped.
   * @throws The error of the first hook that failed, `CONTEXT_SHUTDOWN_TIMEOUT` for one still running after
   * `app.shutdownTimeout`.
   */
  public async stop(): Promise<void> {
    if (!this._started) {
      logger.warn('Trying to stop already stopped or not started application.');
      return;
    }

    this._started = false;

    this.removeProcessHandlers();

    // Without a handler, a rejection nobody awaits would end the process in the middle of the stop
    const onRejection = (err: unknown) =>
      logger.error(err, 'Unhandled rejection while stopping application');
    process.on('unhandledRejection', onRejection);
    try {
      await this.destroy();
    } finally {
      process.off('unhandledRejection', onRejection);
    }

    logger.info('Application stopped');
  }

  /**
   * Adds the process handlers that stop the application gracefully on a termination signal, an unhandled rejection,
   * or an uncaught exception, and then exit the process.
   *
   * @internal
   */
  private addProcessHandlers(): void {
    const shutdown = async () => {
      // A second signal stops the application at once
      if (this._endShutdownDelay) {
        this._endShutdownDelay();
        return;
      }
      // Its own handlers are removed by the stop, so a failure of it is handled here
      try {
        await this.delayShutdown();
        await this.stop();
      } catch (e) {
        logger.error(e, `Error while trying to stop application`);
        process.exit(1);
      }
      process.exit(0);
    };

    const fail =
      (message: string, exitCode: number) => async (err: unknown) => {
        logger.fatal(err, message);
        try {
          await this.stop();
        } catch (e) {
          logger.error(e, `Error while trying to stop application`);
        }
        process.exit(exitCode);
      };

    this._processHandlers = [
      ['SIGTERM', shutdown],
      ['SIGINT', shutdown],
      ['unhandledRejection', fail('Unhandled rejection', 1)],
      ['uncaughtException', fail('Uncaught exception', 2)]
    ];

    for (const [event, handler] of this._processHandlers) {
      process.on(event, handler);
    }
  }

  /**
   * Keeps serving for `app.shutdownDelay` with the readiness already failing, so the load balancer stops sending
   * requests to the instance before its server closes. Only an application that was ready waits.
   *
   * @internal
   */
  private async delayShutdown(): Promise<void> {
    const delay = appConfig.SHUTDOWN_DELAY;
    const health = injectCreated(HealthService);
    if (!delay || !health || !(await health.checkReadiness())) {
      return;
    }

    health.setReady(false);
    logger.info(
      { delayMs: delay },
      'Stopping application, serving until the load balancer leaves it'
    );
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, delay);
      this._endShutdownDelay = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this._endShutdownDelay = undefined;
  }

  /**
   * Removes the process handlers added on start, so a stopped application no longer reacts to the process events.
   *
   * @internal
   */
  private removeProcessHandlers(): void {
    for (const [event, handler] of this._processHandlers) {
      process.off(event, handler);
    }
    this._processHandlers = [];
  }
}
