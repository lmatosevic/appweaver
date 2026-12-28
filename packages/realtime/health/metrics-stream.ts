import { healthMetricsConfig, SystemMetricsSchema } from '@appweaver/core';
import { healthMetricsAccess } from '@appweaver/web';
import { createStream } from '../stream/create-stream';

/** The name of the stream of the system metrics, subscribed to as `stream:health.metrics`. */
export const HEALTH_METRICS_STREAM = 'health.metrics';

/**
 * Creates the `health.metrics` stream when the system metrics are sampled (`healthCheck.metrics.enabled`) and
 * streamed (`healthCheck.metrics.stream`): the samples of an instance, under the key of its ID, for the users who may
 * read the `/health/metrics` route.
 */
export function registerHealthMetricsStream(): void {
  if (!healthMetricsConfig.ENABLED || !healthMetricsConfig.STREAM) {
    return;
  }
  const access = healthMetricsAccess();
  createStream({
    name: HEALTH_METRICS_STREAM,
    description:
      'The system metrics of an instance, a sample every `healthCheck.metrics.sampleInterval`, under the key of ' +
      'the `instance.id` of the `/health/metrics` route',
    codec: 'json',
    chunk: SystemMetricsSchema,
    public: !access.auth,
    roles: access.roles,
    permissions: access.permissions,
    // A sample only tells the present
    replay: { from: 'none' },
    onSlow: 'drop'
  });
}
