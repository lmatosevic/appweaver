import { HealthClient } from '../../../clients/modules/health-client';
import { ClientError } from '../../../errors';
import { createStubClient } from '../../fixtures/stub-client';

describe('health-client', () => {
  describe('check', () => {
    test('returns the health check data', async () => {
      const stub = createStubClient({ data: { status: 'up' } });
      const health = new HealthClient<any>(stub.client, '/health');

      await expect(health.check()).resolves.toEqual({ status: 'up' });
      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/health/check'
      });
    });

    test('returns the error body for an unavailable service response', async () => {
      const stub = createStubClient({
        error: { status: 'down', services: { database: 'down' } },
        response: new Response(null, { status: 503 })
      });
      const health = new HealthClient<any>(stub.client, '/health');

      await expect(health.check()).resolves.toEqual({
        status: 'down',
        services: { database: 'down' }
      });
    });

    test('throws a ClientError for any other error response', async () => {
      const stub = createStubClient({
        error: { detail: 'Forbidden', code: 'AUTH_FORBIDDEN', status: 403 },
        response: new Response(null, { status: 403 })
      });
      const health = new HealthClient<any>(stub.client, '/health');

      await expect(health.check()).rejects.toThrow(ClientError);
    });
  });

  describe('metrics', () => {
    test('returns the system metrics of the instance', async () => {
      const sample = { instance: { id: 'api-1' }, cpu: { process: 0.1 } };
      const stub = createStubClient({ data: sample });
      const health = new HealthClient<any>(stub.client, '/health');

      await expect(health.metrics()).resolves.toEqual(sample);
      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/health/metrics'
      });
    });
  });

  describe('live', () => {
    test('requests the liveness endpoint', async () => {
      const stub = createStubClient({ data: { live: true } });
      const health = new HealthClient<any>(stub.client, '/health');

      await expect(health.live()).resolves.toEqual({ live: true });
      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/health/live'
      });
    });
  });

  describe('ready', () => {
    test('requests the readiness endpoint', async () => {
      const stub = createStubClient({ data: { ready: true } });
      const health = new HealthClient<any>(stub.client, '/health');

      await expect(health.ready()).resolves.toEqual({ ready: true });
      expect(stub.lastCall()).toMatchObject({
        method: 'get',
        path: '/health/ready'
      });
    });

    test('returns the error body while the server is not ready', async () => {
      const stub = createStubClient({
        error: { ready: false },
        response: new Response(null, { status: 503 })
      });
      const health = new HealthClient<any>(stub.client, '/health');

      await expect(health.ready()).resolves.toEqual({ ready: false });
    });

    test('throws a ClientError for any other error response', async () => {
      const stub = createStubClient({
        error: { detail: 'Too many requests', status: 429 },
        response: new Response(null, { status: 429 })
      });
      const health = new HealthClient<any>(stub.client, '/health');

      await expect(health.ready()).rejects.toThrow(ClientError);
    });
  });

  describe('raw', () => {
    test('resolves the status of an unavailable service as the data', async () => {
      const body = { status: 'down', services: { database: 'down' } };
      const stub = createStubClient({
        error: body,
        response: new Response(null, { status: 503 })
      });
      const health = new HealthClient<any>(stub.client, '/health');

      const { data, error, response } = await health.raw.check();

      expect(data).toEqual(body);
      expect(error).toBeUndefined();
      expect(response.status).toBe(503);
    });

    test('resolves the data of a ready server', async () => {
      const stub = createStubClient({ data: { ready: true } });
      const health = new HealthClient<any>(stub.client, '/health');

      await expect(health.raw.ready()).resolves.toMatchObject({
        data: { ready: true }
      });
    });

    test('resolves any other error response without throwing', async () => {
      const error = { status: 403, code: 'AUTH_FORBIDDEN' };
      const stub = createStubClient({
        error,
        response: new Response(null, { status: 403 })
      });
      const health = new HealthClient<any>(stub.client, '/health');

      const result = await health.raw.ready();

      expect(result.error).toEqual(error);
      expect(result.data).toBeUndefined();
      expect(result.response.status).toBe(403);
    });
  });
});
