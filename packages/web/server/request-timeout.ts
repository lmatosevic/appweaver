import { RouteOptions } from 'fastify';
import { Server } from '../types/server';
import { serverConfig } from './server-config';

// The longest timer of Node, about 24.8 days: a route without a timeout on a server with one, which Fastify refuses
const NO_TIMEOUT = 2 ** 31 - 1;

/**
 * The options of the Fastify server for `server.requestTimeout`: the time from routing a request to its response.
 *
 * @return {{ handlerTimeout: number }} The server timeout, `0` for none.
 */
export function requestTimeoutOptions(): { handlerTimeout: number } {
  return { handlerTimeout: serverConfig.REQUEST_TIMEOUT };
}

/**
 * Sets the timeout of every route from the `timeout` option of its config, and the static files to
 * `server.transferTimeout`, before Fastify reads it.
 *
 * @param {Server} server - The server.
 */
export function registerRequestTimeout(server: Server): void {
  const staticPrefix = serverConfig.STATIC_ROUTE_PREFIX.replace(/\/$/, '');

  server.addHook('onRoute', (route: RouteOptions) => {
    if (route.handlerTimeout !== undefined) {
      return;
    }

    const config = route.config;
    const timeout =
      config?.timeout ??
      (serverConfig.STATIC_ENABLED && isUnder(route.url, staticPrefix)
        ? serverConfig.TRANSFER_TIMEOUT
        : undefined);
    const handlerTimeout = routeTimeout(timeout);
    if (handlerTimeout !== undefined) {
      route.handlerTimeout = handlerTimeout;
    }
  });
}

/**
 * The timeout of the routes streaming a file or an export, or receiving an upload.
 *
 * @return {number} `server.transferTimeout`.
 */
export function transferTimeout(): number {
  return serverConfig.TRANSFER_TIMEOUT;
}

/** The Fastify `handlerTimeout` of a route timeout, `0` being none. */
function routeTimeout(timeout: number | undefined): number | undefined {
  if (timeout === undefined) {
    return undefined;
  }
  if (timeout > 0) {
    return timeout;
  }
  // Fastify takes a positive timeout only on a route of a server with one
  return serverConfig.REQUEST_TIMEOUT > 0 ? NO_TIMEOUT : undefined;
}

function isUnder(url: string, prefix: string): boolean {
  return url === prefix || url.startsWith(`${prefix}/`);
}
