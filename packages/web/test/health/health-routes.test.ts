import Fastify, { FastifyReply, FastifyRequest } from 'fastify';
import { configOverrides, HealthCheckStatus } from '@appweaver/common';
import { define, HealthService, SystemMetricsService } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import { ProblemDetailsSchema } from '../../errors';
import { health } from '../../health/health-routes';
import { LiveResponse, ReadyResponse } from '../../health/health-schema';
import { Server } from '../../types/server';

const sample = {
  timestamp: '2026-03-24T16:35:09.521Z',
  instance: {
    id: 'api-1',
    hostname: 'api',
    pid: 1,
    uptime: 12.5,
    nodeVersion: 'v24.7.0'
  },
  cpu: { cores: 4, process: 0.12, host: 0.3, loadAverage: [0.5, 0.4, 0.3] },
  memory: {
    rss: 100,
    heapUsed: 50,
    heapTotal: 60,
    heapLimit: 4_000_000_000,
    external: 5,
    arrayBuffers: 1,
    limit: 8_000_000_000,
    available: 6_000_000_000,
    hostTotal: 16_000_000_000,
    hostFree: 9_000_000_000
  },
  eventLoop: {
    utilization: 0.05,
    delay: { mean: 0.2, p50: 0.1, p99: 1.5, max: 3 }
  },
  disks: [{ path: '/app', total: 1000, free: 400, used: 600 }],
  sources: { realtime: { connections: 3 }, storage: { driver: 'local' } }
};

describe('health-routes', () => {
  let server: Server;
  let ready: boolean;
  let status: HealthCheckStatus;

  /** Starts a server with the health routes, registered with the config of the test. */
  async function start(): Promise<void> {
    server = Fastify();
    // The schemas the health routes create while registering are added to the running server
    define({ instance: server }, 'HttpServer');
    server.addSchema(ProblemDetailsSchema);
    server.addSchema(ReadyResponse);
    server.addSchema(LiveResponse);
    // Authenticates by a header naming the roles of the user, checked against the config of the route
    server.decorate(
      'authenticate',
      () => async (request: FastifyRequest, reply: FastifyReply) => {
        const header = request.headers['x-roles'];
        if (header === undefined) {
          return reply.status(401).send({ code: 'AUTH_UNAUTHORIZED' });
        }
        const roles = String(header).split(',');
        const { roles: allowed, permissions } = request.routeOptions.config as {
          roles?: string[];
          permissions?: string[];
        };
        if (
          (allowed && !allowed.some((role) => roles.includes(role))) ||
          (permissions && !permissions.some((p) => roles.includes(p)))
        ) {
          return reply.status(403).send({ code: 'AUTH_FORBIDDEN' });
        }
      }
    );
    server.register(health, { prefix: '/health' });
    await server.ready();
  }

  beforeEach(() => {
    resetContext();
    ready = true;
    status = HealthCheckStatus.Up;
    define(
      {
        checkHealth: async () => ({ database: { status } }),
        checkReadiness: async () => ready,
        healthCheckInstances: () => [{ name: 'database' }]
      },
      HealthService
    );
    define({ snapshot: async () => sample }, SystemMetricsService);
  });

  afterEach(async () => {
    await server.close();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  afterAll(() => {
    resetContext();
  });

  describe('health', () => {
    test('responds with 200 when ready', async () => {
      await start();

      const response = await server.inject({ url: '/health/ready' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ready: true });
    });

    test('responds with 503 while not ready', async () => {
      await start();
      ready = false;

      const response = await server.inject({ url: '/health/ready' });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ ready: false });
    });

    test('stays live while not ready, without authentication', async () => {
      await start();
      ready = false;

      const response = await server.inject({ url: '/health/live' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ live: true });
    });

    test('answers the health check to an authenticated user', async () => {
      await start();

      const anonymous = await server.inject({ url: '/health/check' });
      const user = await server.inject({
        url: '/health/check',
        headers: { 'x-roles': 'User' }
      });

      expect(anonymous.statusCode).toBe(401);
      expect(user.statusCode).toBe(200);
      expect(user.json()).toMatchObject({
        status: HealthCheckStatus.Up,
        checks: { database: { status: HealthCheckStatus.Up } }
      });
    });

    test('responds with 503 when a check is down', async () => {
      await start();
      status = HealthCheckStatus.Down;

      const response = await server.inject({
        url: '/health/check',
        headers: { 'x-roles': 'User' }
      });

      expect(response.statusCode).toBe(503);
      expect(response.json().status).toBe(HealthCheckStatus.Down);
    });

    test('answers the health check to anyone without authentication', async () => {
      configOverrides.HEALTH_CHECK_AUTH = false;
      await start();

      const response = await server.inject({ url: '/health/check' });

      expect(response.statusCode).toBe(200);
    });

    test('keeps the health check for the configured roles and permissions', async () => {
      configOverrides.HEALTH_CHECK_AUTH = false;
      configOverrides.HEALTH_CHECK_ROLES = ['Ops'];
      configOverrides.HEALTH_CHECK_PERMISSIONS = ['health:read'];
      await start();

      const check = (roles?: string) =>
        server.inject({
          url: '/health/check',
          headers: roles ? { 'x-roles': roles } : {}
        });

      expect((await check()).statusCode).toBe(401);
      expect((await check('User')).statusCode).toBe(403);
      expect((await check('Ops')).statusCode).toBe(403);
      expect((await check('Ops,health:read')).statusCode).toBe(200);
      // The readiness stays open to the orchestrator
      expect((await server.inject({ url: '/health/ready' })).statusCode).toBe(
        200
      );
    });
  });

  describe('system metrics', () => {
    test('has no route unless the metrics are enabled', async () => {
      await start();

      const response = await server.inject({
        url: '/health/metrics',
        headers: { 'x-roles': 'Admin' }
      });

      expect(response.statusCode).toBe(404);
    });

    test('answers the latest sample to the users of the health check', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      await start();

      const anonymous = await server.inject({ url: '/health/metrics' });
      const user = await server.inject({
        url: '/health/metrics',
        headers: { 'x-roles': 'User' }
      });

      expect(anonymous.statusCode).toBe(401);
      expect(user.statusCode).toBe(200);
      expect(user.json()).toEqual(sample);
    });

    test('is open to anyone beside a public health check', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      configOverrides.HEALTH_CHECK_AUTH = false;
      await start();

      const response = await server.inject({ url: '/health/metrics' });

      expect(response.statusCode).toBe(200);
    });

    test('keeps the metrics for their own roles beside a public health check', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      configOverrides.HEALTH_CHECK_AUTH = false;
      configOverrides.HEALTH_CHECK_METRICS_ROLES = ['Admin'];
      await start();

      const metrics = (roles?: string) =>
        server.inject({
          url: '/health/metrics',
          headers: roles ? { 'x-roles': roles } : {}
        });

      expect((await server.inject({ url: '/health/check' })).statusCode).toBe(
        200
      );
      expect((await metrics()).statusCode).toBe(401);
      expect((await metrics('User')).statusCode).toBe(403);
      expect((await metrics('Admin')).statusCode).toBe(200);
    });

    test('documents the sample as the response of the route', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      await start();

      expect(server.getSchema('HealthMetricsResponse')).toMatchObject({
        type: 'object',
        properties: { cpu: { type: 'object' }, disks: { type: 'array' } }
      });
    });
  });
});
