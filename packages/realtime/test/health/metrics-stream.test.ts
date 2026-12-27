import { configOverrides } from '@appweaver/common';
import { SystemMetricsSchema } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import {
  HEALTH_METRICS_STREAM,
  registerHealthMetricsStream
} from '../../health/metrics-stream';
import { findStream } from '../../stream/create-stream';

describe('metrics-stream', () => {
  beforeEach(() => {
    resetContext();
  });

  afterEach(() => {
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  afterAll(() => {
    resetContext();
  });

  describe('registerHealthMetricsStream', () => {
    test('creates no stream unless the metrics are enabled', () => {
      registerHealthMetricsStream();

      expect(findStream(HEALTH_METRICS_STREAM)).toBeUndefined();
    });

    test('creates no stream once the streaming is turned off', () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      configOverrides.HEALTH_CHECK_METRICS_STREAM = false;

      registerHealthMetricsStream();

      expect(findStream(HEALTH_METRICS_STREAM)).toBeUndefined();
    });

    test('creates the stream of the samples for the authenticated users', () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;

      registerHealthMetricsStream();

      expect(findStream('health.metrics')?.config).toMatchObject({
        name: 'health.metrics',
        codec: 'json',
        chunk: SystemMetricsSchema,
        public: false,
        roles: undefined,
        permissions: undefined,
        replay: { from: 'none' },
        onSlow: 'drop'
      });
    });

    test('takes the access of the metrics route', () => {
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      configOverrides.HEALTH_CHECK_AUTH = false;

      registerHealthMetricsStream();
      expect(findStream(HEALTH_METRICS_STREAM)?.config.public).toBe(true);

      resetContext();
      configOverrides.HEALTH_CHECK_METRICS_ROLES = ['admin'];
      configOverrides.HEALTH_CHECK_METRICS_PERMISSIONS = ['metrics:read'];
      registerHealthMetricsStream();

      expect(findStream(HEALTH_METRICS_STREAM)?.config).toMatchObject({
        public: false,
        roles: ['admin'],
        permissions: ['metrics:read']
      });
    });
  });
});
