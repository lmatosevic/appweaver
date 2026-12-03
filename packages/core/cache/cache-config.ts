import { Type } from 'typebox';
import {
  CacheEvictionStrategy,
  CacheInvalidationStrategy,
  defineConfig,
  Duration,
  Size
} from '@appweaver/common';

export const cacheConfig = defineConfig('cache', {
  /** Enable the caching system. Default: `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** Clear all cache entries on application startup. Default: `false`. */
  CLEAN_START: Type.Boolean({ default: false }),
  /** Prefix prepended to all cache keys. Default: `'cache:'`. */
  KEY_PREFIX: Type.String({ default: 'cache:' }),
  /** Maximum number of items in the cache. Default: `1000`. */
  MAX_ITEMS: Type.Integer({ default: 1000 }),
  /** Maximum size used by the cache, bytes or a size string (`'64MB'`). Unlimited when unset. */
  MAX_SIZE: Type.Optional(Size()),
  /** Default time-to-live of the cache entries, milliseconds or a duration string. Default: `5000` (5 sec). */
  DEFAULT_TTL: Duration({ default: 5000 }),
  /** Grace period before evicting the expired items, milliseconds or a duration string. Default: `1000` (1 sec). */
  EVICTION_GRACE_PERIOD: Duration({ default: 1000 }),
  /** Eviction strategy. Values: `LRU`, `LFU`, `FIFO`. Default: `'LRU'`. */
  EVICTION_STRATEGY: Type.Enum(CacheEvictionStrategy, {
    default: CacheEvictionStrategy.LRU
  }),
  /** Defer eviction to a background process. Default: `false`. */
  EVICTION_DEFERRED: Type.Boolean({ default: false }),
  /** Invalidation strategy. Values: `expire-related`, `expire-all`, `none`. Default: `'expire-related'`. */
  INVALIDATION_STRATEGY: Type.Enum(CacheInvalidationStrategy, {
    default: CacheInvalidationStrategy.ExpireRelated
  }),
  /** Defer invalidation to a background process. Default: `false`. */
  INVALIDATION_DEFERRED: Type.Boolean({ default: false }),
  /** Return empty results instead of failing when the cache backend errors, e.g. while Redis is down. Default: `true`. */
  SKIP_ON_ERROR: Type.Boolean({ default: true }),
  /** Cache provider: `auto` or `memory` (the cache stored in the `Memory` provider), or the module path of an
   * implementation. Default: `'auto'`. */
  PROVIDER: Type.String({ default: 'auto' })
});
