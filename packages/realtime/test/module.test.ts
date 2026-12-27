import path from 'node:path';
import { configOverrides } from '@appweaver/common';
import { resetContext, sourceLoggerNames } from '@appweaver/testing';
import * as sections from '../config';
import manifest from '../module';
import { findStream } from '../stream/create-stream';

describe('module', () => {
  test('lists every config section of the package', () => {
    const all = Object.values(sections).filter((value) =>
      Object.isFrozen(value)
    );

    expect(new Set(manifest.config)).toEqual(new Set(all));
  });

  test('lists every logger of the package', () => {
    expect([...(manifest.loggers ?? [])].sort()).toEqual(
      sourceLoggerNames(path.join(__dirname, '..'))
    );
  });

  test('loads the ticket service, the stream hub, the gateway and the metrics publisher', async () => {
    const [tickets, hub, gateway, publisher] = manifest.services ?? [];

    expect(await tickets.load()).toHaveProperty('TicketService');
    expect(await hub.load()).toHaveProperty('StreamHub');
    expect(await gateway.load()).toHaveProperty('RealtimeGateway');
    // The class is its only export, the one defined as the service
    expect(Object.keys((await publisher.load()) as object)).toEqual([
      'HealthMetricsPublisher'
    ]);
  });

  test('creates the stream of the system metrics in its main part', async () => {
    resetContext();
    configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;

    try {
      await (manifest.main as () => Promise<unknown>)();

      expect(findStream('health.metrics')).toBeDefined();
    } finally {
      delete configOverrides.HEALTH_CHECK_METRICS_ENABLED;
      resetContext();
    }
  });

  test('requires the web module', () => {
    expect(manifest.requires).toEqual(['@appweaver/web']);
  });
});
