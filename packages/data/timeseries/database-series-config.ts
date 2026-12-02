import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const databaseSeriesConfig = defineConfig('timeseries.database', {
  /** How long the `database` provider keeps the points, milliseconds or a duration string of whole seconds
   * (`'365d'`), overridden by the `seriesOptions.retention` of a model, every point kept when unset. */
  RETENTION: Type.Optional(Duration({ minimum: 1000 }))
});
