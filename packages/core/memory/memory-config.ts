import { Type } from 'typebox';
import { defineConfig, Size } from '@appweaver/common';

export const memoryConfig = defineConfig('memory', {
  /** Memory provider: `auto` (`redis` when its module is enabled, otherwise `memory`), `memory`, `redis`, or the
   * module path of an implementation. Default: `'auto'`. */
  PROVIDER: Type.String({ default: 'auto' }),
  /** Maximum size of the in-memory store, bytes or a size string (`'64MB'`). Unlimited when unset. */
  MAX_SIZE: Type.Optional(Size())
});
