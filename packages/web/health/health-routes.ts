import { HealthCheckStatus } from '@appweaver/common';
import {
  healthMetricsConfig,
  HealthService,
  inject,
  SystemMetricsService
} from '@appweaver/core';
import { healthCheckAccess, healthMetricsAccess } from './health-access';
import { healthCheckConfig } from './health-check-config';
import {
  createHealthCheckSchema,
  createHealthMetricsSchema,
  healthReadySchema
} from './health-schema';
import { Server } from '../types/server';

/**
 * Registers the health check, readiness and, with `healthCheck.metrics.enabled`, system metrics routes.
 *
 * @param {Server} server - The server to register the routes on.
 */
export function health(server: Server): void {
  const { authenticate } = server;

  const healthService = inject(HealthService);

  const checkAccess = healthCheckAccess();
  const healthCheckSchema = createHealthCheckSchema(
    healthService.healthCheckInstances().map((s) => s.name),
    checkAccess
  );

  server.get(
    '/check',
    {
      schema: healthCheckSchema,
      onRequest: checkAccess.auth ? authenticate() : undefined,
      config: {
        roles: checkAccess.roles,
        permissions: checkAccess.permissions,
        // The same answer for every user
        cache: { ttl: healthCheckConfig.CACHE_TTL, scope: 'shared' },
        rateLimit: {
          max: 12
        }
      }
    },
    async (_, reply) => {
      const healthCheck = await healthService.checkHealth();

      const allUp = Object.values(healthCheck).every(
        (check) => check.status === HealthCheckStatus.Up
      );

      return reply.status(allUp ? 200 : 503).send({
        status: allUp ? HealthCheckStatus.Up : HealthCheckStatus.Down,
        timestamp: new Date(),
        checks: healthCheck
      });
    }
  );

  server.get(
    '/ready',
    {
      schema: healthReadySchema
    },
    async (_, reply) => {
      const ready = await healthService.checkReadiness();

      return reply.status(ready ? 200 : 503).send({ ready });
    }
  );

  if (healthMetricsConfig.ENABLED) {
    const metricsService = inject(SystemMetricsService);
    const metricsAccess = healthMetricsAccess();

    server.get(
      '/metrics',
      {
        schema: createHealthMetricsSchema(metricsAccess),
        onRequest: metricsAccess.auth ? authenticate() : undefined,
        config: {
          roles: metricsAccess.roles,
          permissions: metricsAccess.permissions,
          // A dashboard polling every sample
          rateLimit: {
            max: 120
          }
        }
      },
      async () => metricsService.snapshot()
    );
  }
}
