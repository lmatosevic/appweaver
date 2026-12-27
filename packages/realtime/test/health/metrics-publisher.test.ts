import { configOverrides } from '@appweaver/common';
import { define, SystemMetrics, SystemMetricsService } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import { HealthMetricsPublisher } from '../../health/metrics-publisher';
import { registerHealthMetricsStream } from '../../health/metrics-stream';
import { StreamInstance } from '../../stream/stream-instance';
import {
  openEventStream,
  RealtimeServer,
  startRealtimeServer,
  TestSocket
} from '../fixtures/realtime-server';

const user = { id: 1, email: 'user@test.com', enabled: true, roles: [] };
const admin = {
  id: 2,
  email: 'admin@test.com',
  enabled: true,
  roles: [{ id: 1, name: 'admin', permissions: [] }]
};

describe('metrics-publisher', () => {
  let app: RealtimeServer | undefined;
  let metrics: SystemMetricsService;
  let publisher: HealthMetricsPublisher;
  let sockets: TestSocket[];

  /** Starts the realtime server of an instance sampling its metrics every 100 milliseconds. */
  const start = async () => {
    configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
    configOverrides.HEALTH_CHECK_METRICS_SAMPLE_INTERVAL = 100;
    registerHealthMetricsStream();
    app = await startRealtimeServer();
    await publisher.onReady();
    await metrics.onReady();
    return app;
  };

  const ticket = async (authUser: object) => {
    const response = await fetch(`${app!.url}/ticket`, {
      method: 'POST',
      headers: { 'x-user': JSON.stringify(authUser) }
    });
    return (await response.json()).ticket as string;
  };

  const connect = async (authUser: object = user) => {
    const socket = await TestSocket.open(
      `${app!.ws}/ws?ticket=${await ticket(authUser)}`
    );
    sockets.push(socket);
    await socket.next((m) => m.type === 'welcome');
    return socket;
  };

  beforeEach(() => {
    resetContext();
    sockets = [];
    metrics = new SystemMetricsService();
    define(metrics, SystemMetricsService);
    publisher = new HealthMetricsPublisher();
  });

  afterEach(async () => {
    sockets.forEach((socket) => socket.close());
    await publisher.onShutdown();
    await metrics.onShutdown();
    await app?.close();
    app = undefined;
    jest.restoreAllMocks();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  afterAll(() => {
    resetContext();
  });

  describe('onReady', () => {
    test('streams the samples of the instance over the WebSocket and SSE', async () => {
      await start();
      const subscription = {
        id: 'm',
        channel: 'stream:health.metrics',
        key: metrics.instanceId
      };
      const socket = await connect();
      socket.send({ type: 'subscribe', ...subscription });
      await socket.next((m) => m.type === 'subscribed');
      const events = await openEventStream(
        `${app!.url}/events?ticket=${await ticket(user)}&subscriptions=${encodeURIComponent(
          JSON.stringify([subscription])
        )}`
      );
      await events.next((m) => m.type === 'subscribed');

      const viaSocket = await socket.next((m) => m.type === 'chunk');
      const viaEvents = await events.next((m) => m.type === 'chunk');
      events.abort();

      const sample = viaSocket.data as SystemMetrics;
      expect(sample.instance.id).toBe(metrics.instanceId);
      expect(sample.memory.rss).toBeGreaterThan(0);
      expect(sample.sources.realtime).toEqual({
        connections: expect.any(Number),
        channels: expect.any(Number),
        calls: 0
      });
      expect(viaEvents.data.instance.id).toBe(metrics.instanceId);
      // The next sample follows
      await socket.next((m) => m.type === 'chunk' && m.seq > viaSocket.seq);
    });

    test('writes no sample while nobody is subscribed', async () => {
      const write = jest.spyOn(StreamInstance.prototype, 'write');
      await start();

      await new Promise((resolve) => setTimeout(resolve, 250));

      expect(write).not.toHaveBeenCalled();
    });

    test('refuses the users without the role of the metrics', async () => {
      configOverrides.HEALTH_CHECK_METRICS_ROLES = ['admin'];
      await start();
      const subscribe = async (authUser: object) => {
        const socket = await connect(authUser);
        socket.send({
          type: 'subscribe',
          id: 'm',
          channel: 'stream:health.metrics',
          key: metrics.instanceId
        });
        return socket.next(
          (m) => m.type === 'subscribed' || m.type === 'error'
        );
      };

      expect(await subscribe(user)).toMatchObject({
        type: 'error',
        error: { code: 'REALTIME_SUBSCRIPTION_DENIED' }
      });
      expect((await subscribe(admin)).type).toBe('subscribed');
    });

    test('opens nothing without the stream', async () => {
      app = await startRealtimeServer();
      const listen = jest.spyOn(metrics, 'onSample');

      await publisher.onReady();

      expect(listen).not.toHaveBeenCalled();
    });

    test('opens the stream once, however often it is ready', async () => {
      const listen = jest.spyOn(metrics, 'onSample');
      await start();

      await publisher.onReady();

      expect(listen).toHaveBeenCalledTimes(1);
    });
  });

  describe('onShutdown', () => {
    test('ends the stream of its subscribers and stops listening', async () => {
      await start();
      const socket = await connect();
      socket.send({
        type: 'subscribe',
        id: 'm',
        channel: 'stream:health.metrics',
        key: metrics.instanceId
      });
      await socket.next((m) => m.type === 'chunk');
      const write = jest.spyOn(StreamInstance.prototype, 'write');

      await publisher.onShutdown();
      // Shut down twice, i.e. by the test
      await publisher.onShutdown();
      const end = await socket.next((m) => m.type === 'stream.end');
      await new Promise((resolve) => setTimeout(resolve, 250));

      expect(end).toMatchObject({ type: 'stream.end' });
      expect(write).not.toHaveBeenCalled();
    });
  });
});
