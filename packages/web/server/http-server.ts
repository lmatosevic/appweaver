import {
  createLogger,
  LIFECYCLE,
  OnReady,
  OnShutdown
} from '@appweaver/common';
import { Application, inject } from '@appweaver/core';
import { Server } from '../types/server';
import { createServer } from './create-server';
import { RegisteredRoute, registeredRoutes } from './route-registry';
import { serverConfig } from './server-config';

const logger = createLogger('server');

/**
 * The HTTP server of the application, a lifecycle service of the `@appweaver/web` module. The server is created with
 * the service, once every module and file of the application is loaded, listens when the application is ready
 * (unless `SERVER_LISTEN` is `false`), and closes before any service is destroyed.
 */
export class HttpServer implements OnReady, OnShutdown {
  static [LIFECYCLE] = true;

  /** The Fastify instance. */
  public readonly instance: Server = createServer();

  public async onReady(): Promise<void> {
    if (serverConfig.LISTEN) {
      await this.listen();
    }
  }

  public async onShutdown(): Promise<void> {
    // The server stops accepting requests and waits for the in-flight ones
    // first, so none of them reaches an already destroyed service
    await this.instance.close();
    logger.debug('Server closed');
  }

  /**
   * Starts listening on the configured host and port.
   *
   * @return {Promise<string>} The URL the server listens on.
   */
  public async listen(): Promise<string> {
    return this.instance.listen({
      port: serverConfig.PORT,
      host: serverConfig.HOST,
      listenTextResolver: (address) => `Server listening on ${address}`
    });
  }

  /**
   * Generates and returns the OpenAPI specification in JSON or YAML format.
   *
   * @param {'json' | 'yaml'} [format='json'] - The format in which to generate specification.
   * @return {Promise<string>} The JSON or YAML formatted OpenAPI specification.
   */
  public async spec(format: 'json' | 'yaml' = 'json'): Promise<string> {
    await this.instance.ready();

    const document = this.instance.swagger({ yaml: format === 'yaml' });

    if (typeof document === 'string') {
      return document;
    }

    return JSON.stringify(document, null, 4);
  }

  /**
   * The routes of the server, once every plugin registered them, with their config.
   *
   * @return {Promise<RegisteredRoute[]>} The routes, in their order of registration.
   */
  public async routes(): Promise<RegisteredRoute[]> {
    await this.instance.ready();
    return registeredRoutes(this.instance);
  }
}

declare module '@appweaver/core/app/application' {
  interface Application {
    /** The Fastify instance of the HTTP server, added by `@appweaver/web`. */
    readonly server: Server;

    /**
     * Generates and returns the OpenAPI specification in JSON or YAML format, added by `@appweaver/web`.
     *
     * @param {'json' | 'yaml'} [format='json'] - The format in which to generate specification.
     * @return {Promise<string>} The JSON or YAML formatted OpenAPI specification.
     */
    spec(format?: 'json' | 'yaml'): Promise<string>;
  }
}

// The application of core knows nothing of the server, which this module adds
Object.defineProperty(Application.prototype, 'server', {
  configurable: true,
  get: () => inject(HttpServer).instance
});
Application.prototype.spec = (format: 'json' | 'yaml' = 'json') =>
  inject(HttpServer).spec(format);
