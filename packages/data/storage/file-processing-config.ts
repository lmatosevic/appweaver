import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const fileProcessingConfig = defineConfig('storage.processing', {
  /** Process the files of the `fileProcessing` queue in this instance, `false` for the instances leaving them to
   * another one, i.e. the API instances beside a worker. Default: `true`. */
  WORKER: Type.Boolean({ default: true }),
  /** The most files this instance processes in the background at once. Default: `2`. */
  CONCURRENCY: Type.Integer({ default: 2, minimum: 1 }),
  /** How many times the processing of a file is tried before it is marked `failed`. A file that is not of its type
   * fails at once. Default: `3`. */
  ATTEMPTS: Type.Integer({ default: 3, minimum: 1 }),
  /** How long a file stays `pending` or `processing` before the `fileProcessing` maintenance job sends it to the queue
   * again, i.e. after a restart lost its job, milliseconds or a duration string. Longer than the processing of a file
   * takes. Default: `'15m'`. */
  STALE_AFTER: Duration({ default: '15m', minimum: 1000 }),
  /** Directory of the temporary files of the files being processed (default: the temporary directory of the
   * system). */
  TEMP_DIR: Type.Optional(Type.String())
});
