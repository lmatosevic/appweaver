import { Server } from '../types/server';
import { serverConfig } from './server-config';

/** A route of the server, as `weaver routes` lists it. */
export type RegisteredRoute = {
  method: string;
  url: string;
  /** The `config` of the route: the resolved options of a resource route (`resourceModelName`, `resourceRouteName`,
   * `public`, `roles`, `permissions`, `auth`, `cache: { ttl, scope }`, ...) or the ones of `registerRoute` */
  config: Record<string, unknown>;
  /** The OpenAPI security requirements of its schema, `[]` for a route without authentication */
  security?: unknown[];
};

const registries = new WeakMap<Server, RegisteredRoute[]>();

/**
 * Records every route the server registers from now on, read by `registeredRoutes`.
 *
 * @param {Server} server - The server.
 */
export function trackRoutes(server: Server): void {
  const routes: RegisteredRoute[] = [];
  registries.set(server, routes);
  server.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) {
      // The HEAD route Fastify adds to every GET route is not one of the application
      if (method !== 'HEAD') {
        routes.push({
          method,
          url: route.url,
          config: (route.config ?? {}) as Record<string, unknown>,
          security: (route.schema as { security?: unknown[] } | undefined)
            ?.security
        });
      }
    }
  });
}

/**
 * The routes the server registered since `trackRoutes`, in their order.
 *
 * @param {Server} server - The server.
 * @return {RegisteredRoute[]} The routes.
 */
export function registeredRoutes(server: Server): RegisteredRoute[] {
  return registries.get(server) ?? [];
}

/**
 * The prefix the resource routes of a base path are registered under, below the `server.apiPrefix`.
 *
 * @param {string} basePath - The base path of the resource routes.
 * @return {string} The prefix, i.e. `/api/posts`.
 */
export function resourceRoutesPrefix(basePath: string): string {
  return [serverConfig.API_PREFIX, basePath].join('/').replace(/\/{2,}/g, '/');
}
