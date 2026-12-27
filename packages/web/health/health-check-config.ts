import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const healthCheckConfig = defineConfig('healthCheck', {
  /** Enable the health check endpoint. Default: `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** Require authentication for the health check and the metrics. Default: `true`. */
  AUTH: Type.Boolean({ default: true }),
  /** Roles allowed to read the health check, one of them being enough, which also requires authentication.
   * Default: any authenticated user. */
  ROLES: Type.Optional(Type.Array(Type.String())),
  /** Permissions allowed to read the health check, one of them being enough, which also requires authentication.
   * Default: any authenticated user. */
  PERMISSIONS: Type.Optional(Type.Array(Type.String())),
  /** URL prefix for health check routes. Default: `'/health'`. */
  ROUTE_PREFIX: Type.String({ default: '/health' }),
  /** Cache TTL for the health check response, milliseconds or a duration string. Default: `3000` (3 sec). */
  CACHE_TTL: Duration({ default: 3000 })
});

/** The keys of the `healthCheck.metrics` section web reads, beside the sampling keys of `@appweaver/core`. */
export const healthMetricsAccessConfig = defineConfig('healthCheck.metrics', {
  /** Roles allowed to read the system metrics, one of them being enough, which also requires authentication.
   * Default: the ones of `healthCheck.roles`. */
  ROLES: Type.Optional(Type.Array(Type.String())),
  /** Permissions allowed to read the system metrics, one of them being enough, which also requires authentication.
   * Default: the ones of `healthCheck.permissions`. */
  PERMISSIONS: Type.Optional(Type.Array(Type.String()))
});
