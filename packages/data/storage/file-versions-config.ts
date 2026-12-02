import { Type } from 'typebox';
import { defineConfig, Duration } from '@appweaver/common';

export const fileVersionsConfig = defineConfig('storage.versions', {
  /** Keep the previous versions of the files when a file is uploaded again, with the routes listing and deleting
   * them. The `versions` of a file field overrides the limits, `false` turning it off for the field.
   * Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** The most versions of a file kept, the current one included, `0` for no limit. Default: `10`. */
  MAX_COUNT: Type.Integer({ minimum: 0, default: 10 }),
  /** How long a version is kept once replaced, milliseconds or a duration string (`'30d'`), kept until `MAX_COUNT`
   * drops it when unset. */
  MAX_AGE: Type.Optional(Duration({ minimum: 1000 })),
  /** How often the versions older than their `MAX_AGE` are deleted, milliseconds or a duration string. Default:
   * `'1h'`. */
  PRUNE_INTERVAL: Duration({ default: '1h', minimum: 1000 })
});
