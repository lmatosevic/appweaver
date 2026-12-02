import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const databaseSeriesConfig = defineConfig('timeseries.database', {
  /** How long the `database` provider keeps the points, milliseconds or a duration string of whole seconds
   * (`'365d'`), overridden by the `seriesOptions.retention` of a model, every point kept when unset. */
  RETENTION: Type.Optional(Duration({ minimum: 1000 })),
  /** How often the `database` provider deletes the points older than their retention, milliseconds or a duration
   * string. Default: `'1h'`. */
  RETENTION_INTERVAL: Duration({ default: '1h', minimum: 1000 }),
  /** Delete the expired points in this instance, `false` for the other instances of an application whose deletes run
   * in one instance (or in a task calling `purge`). Default: `true`. */
  RETENTION_WORKER: Type.Boolean({ default: true })
});
