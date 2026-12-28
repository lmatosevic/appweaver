import type { onRequestHookHandler, RouteOptions } from 'fastify';
import fastifyPlugin from 'fastify-plugin';
import fastifyRateLimit from '@fastify/rate-limit';
import { ErrorCode, isFunction, Memory, RequestError } from '@appweaver/common';
import { inject } from '@appweaver/core';
import { Server } from '../types/server';
import { rateLimitConfig, RateLimitStore } from './server-config';

/** The options of ioredis the connection of the rate limiter sets, web not depending on ioredis. */
type RedisOptions = {
  connectionName: string;
  connectTimeout: number;
  maxRetriesPerRequest: number;
  enableOfflineQueue: boolean;
};

/** The ioredis connection of the rate limiter, closed with the server. */
type RedisClient = { disconnect(): void };

/**
 * Registers the global rate limiter, counting in the Redis connection of the
 * `Memory` provider when it has one.
 */
export function registerRateLimit(server: Server): void {
  const redisClient =
    rateLimitConfig.STORE === RateLimitStore.Auto
      ? inject<Memory<RedisOptions, RedisClient>>(Memory).createClient({
          connectionName: 'rate-limit',
          connectTimeout: 500,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false
        })
      : undefined;

  if (redisClient) {
    server.addHook('onClose', async () => redisClient.disconnect());
  }

  // A secure route takes RATE_LIMIT_SECURE_SKIP_ON_ERROR, before the plugin reads it
  server.addHook('onRoute', (route) => {
    const rateLimit = route.config?.rateLimit;
    if (rateLimit && rateLimit.secure && rateLimit.skipOnError === undefined) {
      route.config = {
        ...route.config,
        rateLimit: {
          ...rateLimit,
          skipOnError: rateLimitConfig.SECURE_SKIP_ON_ERROR
        }
      };
    }
  });

  const routeHooks = new WeakMap<object, number>();
  server.addHook('onRoute', (route) => {
    routeHooks.set(route, onRequestHooks(route).length);
  });

  server.register(fastifyRateLimit, {
    max: rateLimitConfig.MAX,
    timeWindow: rateLimitConfig.WINDOW,
    allowList: rateLimitConfig.ALLOW_LIST,
    skipOnError: rateLimitConfig.SKIP_ON_ERROR,
    nameSpace: 'rate-limit:',
    redis: redisClient,
    onExceeded: (request, key) =>
      request.log.debug({ key, url: request.url }, 'Rate limit exceeded'),
    errorResponseBuilder: (_, context) =>
      new RequestError(
        ErrorCode.RateLimited,
        `Rate limit exceeded, retry in ${context.after}`,
        { retryAfter: Math.ceil(context.ttl / 1000) }
      )
  });

  // The plugin adds its hook after the ones of the route, whose authentication would answer first and leave the
  // requests it refuses uncounted. A limit computed by a function stays there, since it may read the user
  server.register(
    fastifyPlugin(async (scope) => {
      scope.addHook('onRoute', (route) => {
        if (Object.values(route.config?.rateLimit || {}).some(isFunction)) {
          return;
        }
        const hooks = onRequestHooks(route);
        const own = routeHooks.get(route) ?? hooks.length;
        route.onRequest = [...hooks.slice(own), ...hooks.slice(0, own)];
      });
    })
  );
}

/** The `onRequest` hooks of a route as a list. */
function onRequestHooks(route: RouteOptions): onRequestHookHandler[] {
  return [route.onRequest ?? []].flat();
}
