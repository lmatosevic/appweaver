import { LIFECYCLE, OnReady, OnShutdown } from '@appweaver/common';
import {
  inject,
  SystemMetricsSchema,
  SystemMetricsService
} from '@appweaver/core';
import { findStream } from '../stream/create-stream';
import { StreamWriter } from '../stream/types';
import { HEALTH_METRICS_STREAM } from './metrics-stream';

/** Writes the samples of the system metrics of this instance to its `health.metrics` stream, while it has subscribers. */
export class HealthMetricsPublisher implements OnReady, OnShutdown {
  static [LIFECYCLE] = true;

  /** @internal */
  private _writer?: StreamWriter<'json', typeof SystemMetricsSchema>;
  /** @internal */
  private _stop?: () => void;

  public async onReady(): Promise<void> {
    const stream = findStream(HEALTH_METRICS_STREAM);
    if (!stream || this._writer) {
      return;
    }
    const metrics = inject(SystemMetricsService);
    const writer = stream.open(metrics.instanceId) as StreamWriter<
      'json',
      typeof SystemMetricsSchema
    >;
    this._writer = writer;
    this._stop = metrics.onSample((sample) => {
      // Encoded for the subscribers only, of this instance and of the ones relaying the stream
      if (!writer.ended && writer.subscribers > 0) {
        writer.write(sample);
      }
    });
  }

  public async onShutdown(): Promise<void> {
    this._stop?.();
    this._stop = undefined;
    const writer = this._writer;
    this._writer = undefined;
    if (writer && !writer.ended) {
      writer.end();
    }
  }
}
