import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const timescaleConfig = defineConfig('timeseries.timescale', {
  /** Time range of a chunk of the hypertables, milliseconds or a duration string of whole seconds (`'7d'`),
   * overridden by the `seriesOptions.chunkInterval` of a model. Default: `'7d'`. */
  CHUNK_INTERVAL: Duration({ default: '7d', minimum: 1000 }),
  /** Age from which the chunks are compressed, milliseconds or a duration string of whole seconds (`'30d'`),
   * overridden by the `seriesOptions.compressAfter` of a model, none compressed when unset. */
  COMPRESS_AFTER: Type.Optional(Duration({ minimum: 1000 })),
  /** Age from which the chunks are dropped, milliseconds or a duration string of whole seconds (`'365d'`),
   * overridden by the `seriesOptions.retention` of a model, every point kept when unset. */
  RETENTION: Type.Optional(Duration({ minimum: 1000 })),
  /** Maximum time the hypertables and their policies take to set up at startup, milliseconds or a duration string.
   * Default: `60000` (1 min). */
  SETUP_TIMEOUT: Duration({ default: 60000, minimum: 1 })
});
