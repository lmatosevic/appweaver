import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

/** The keys of the `healthCheck` section core reads, beside the route keys of `@appweaver/web`. */
export const healthConfig = defineConfig('healthCheck', {
  /** Port of the health listener of an application without a server, answering `/health/check`, `/health/live` and
   * `/health/ready` without authentication, `0` to start none. Default: `0`. */
  PORT: Type.Integer({ default: 0 }),
  /** Host of the health listener. Default: `'0.0.0.0'`. */
  HOST: Type.String({ default: '0.0.0.0' }),
  /** List of health check instance names to include in response. */
  PICK_INSTANCES: Type.Optional(Type.Array(Type.String())),
  /** List of health check instance names to exclude from response. */
  OMIT_INSTANCES: Type.Optional(Type.Array(Type.String()))
});

/** The keys of the `healthCheck.metrics` section core reads: the system metrics of the instance. */
export const healthMetricsConfig = defineConfig('healthCheck.metrics', {
  /** Sample the system metrics of the instance: its CPU, memory, event loop and disks, and the sections of the
   * modules. They are served by the `/health/metrics` route, by the health listener, and, with
   * `@appweaver/realtime`, by the `health.metrics` stream. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** Time between two samples, milliseconds or a duration string. Default: `1000` (1 sec). */
  SAMPLE_INTERVAL: Duration({ default: 1000, minimum: 100 }),
  /** Paths whose filesystems are reported as the disks. Default: `['.']`. */
  DISK_PATHS: Type.Array(Type.String(), { default: ['.'] }),
  /** Stream the samples to the realtime clients, with `@appweaver/realtime`. Default: `true`. */
  STREAM: Type.Boolean({ default: true })
});
