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
  healthLiveSchema,
  healthReadySchema
} from './health-schema';
import { Server } from '../types/server';

/**
 * Registers the health check, liveness, readiness and, with `healthCheck.metrics.enabled`, system metrics routes.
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

  // The probes of the orchestrator are never limited: a refused one would restart the instance, or take it out of
  // the load balancer
  server.get(
    '/live',
    {
      schema: healthLiveSchema,
      config: { rateLimit: false }
    },
    async () => ({ live: true })
  );

  server.get(
    '/ready',
    {
      schema: healthReadySchema,
      config: { rateLimit: false }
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
