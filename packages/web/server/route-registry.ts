import { Server } from '../types/server';

/** A route of the server, as `weaver routes` lists it. */
export type RegisteredRoute = {
  method: string;
  url: string;
  /** The `config` of the route: the options of a resource route (`resourceModelName`, `roles`, `cacheTTL`, ...) */
  config: Record<string, unknown>;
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
          config: (route.config ?? {}) as Record<string, unknown>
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
