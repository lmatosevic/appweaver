import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const healthCheckConfig = defineConfig('healthCheck', {
  /** Enable the health check endpoint. Default: `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** Require authentication for health check. Default: `true`. */
  AUTH: Type.Boolean({ default: true }),
  /** URL prefix for health check routes. Default: `'/health'`. */
  ROUTE_PREFIX: Type.String({ default: '/health' }),
  /** Cache TTL for the health check response, milliseconds or a duration string. Default: `3000` (3 sec). */
  CACHE_TTL: Duration({ default: 3000 })
});
