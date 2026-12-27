# Cache

The cache module provides a key-value store with TTL support, eviction strategies, and automatic invalidation tied to
resource mutations. The one implementation, `MemoryCache` (provider `memory`), stores its entries in the selected
`Memory` provider: in the process by default, in Redis with `MEMORY_PROVIDER=redis` (the default when
`@appweaver/redis` is installed). It is accessed through the abstract `Cache` class and the higher-level `CacheService`.

## `Cache` — low-level provider

Inject the abstract `Cache` class directly when you need raw key-value access.

```ts
import { inject } from '@appweaver/core';
import { Cache } from '@appweaver/common';

const cache = inject(Cache);
```

### Unavailable backend

With `CACHE_SKIP_ON_ERROR` enabled (the default) the cache never fails its callers. While the backing memory (e.g.
Redis) is down or a command fails, every method returns its empty result (`get` → `null`, `has`/`set`/`delete` →
`false`, `deleteMatching` → `0`, `keys` → `[]`), so the callers fall back to the database. The outage is logged once
with an error, and the recovery once with info. Entries written before an outage may have missed invalidations made
during it, so the whole cache is cleared once the memory is available again. Calling code does not need its own
`try`/`catch`around cache access. While the Redis circuit breaker is open, the cache skips Redis entirely
(see [configuration.md](./configuration.md#memory-memory_)).

Set `CACHE_SKIP_ON_ERROR` to `false` to make every method throw the memory error instead, so requests that read or
write the cache fail while its backend is down. Resource cache invalidation still only logs its errors.

#### `cache.get<T>(key)`

Retrieves a cached value. Returns `null` if the key does not exist.

```ts
const user = await cache.get<User>('user:42');
```

#### `cache.has(key)`

Returns `true` if the key exists and has not expired.

```ts
if (await cache.has('user:42')) {
  /* ... */
}
```

#### `cache.set(key, value, ttl?)`

Stores a value. `ttl` is in milliseconds; omit to use `CACHE_DEFAULT_TTL`.

```ts
await cache.set('user:42', user, 30_000); // 30 s
```

#### `cache.delete(key)`

Removes a single entry. Returns `true` if the key existed.

```ts
await cache.delete('user:42');
```

#### `cache.deleteMatching(pattern?)`

Removes all entries whose keys match a glob pattern. Returns the number of removed entries. Omit `pattern` to remove
everything.

```ts
const removed = await cache.deleteMatching('user:*');
```

#### `cache.keys(pattern?)`

Returns all keys matching a glob pattern, or all keys if omitted.

```ts
const keys = await cache.keys('session:*');
```

The `Memory` provider the cache stores its entries in (`memory` or `redis`, injected with `inject(Memory)`) offers
the same `get`, `set`, `has`, `delete`, `deleteMatching`, and `keys` methods, along with `sizeBytes(key)` and
`lock(resource)`. Both store a value as plain JSON: a `Date` is read back as its ISO string, and a value JSON cannot
hold (a circular reference, a `BigInt`, `undefined`) fails with `MEMORY_VALUE_INVALID` naming its key, so turn an
object graph into JSON (references into IDs) before storing it. The `redis` memory keeps no prefix on its keys, so the
applications sharing a Redis server each take a database of their own in `MEMORY_REDIS_URL` (`redis://host:6379/2`,
`rediss://` for TLS), and a fractional time to live is rounded up to whole milliseconds. The memory, the pub/sub and
the BullMQ queue read the URL alike: the credentials are percent-decoded and end at its last `@` (a raw `/`, `?` or `#`
of a password is read as part of it, a `%` is written `%25`), a user alone is the password (`redis://secret@host`), and
the query parameters are ioredis options (`?family=6`). A URL they cannot read fails the startup with
`CONFIGURATION_INVALID` naming `MEMORY_REDIS_URL`, never connecting to `localhost:6379` instead.

---

## `CacheService` — high-level helper

`CacheService` wraps `Cache` with duplicate-check logic, debug logging, and resource-aware invalidation. It is
registered automatically by the framework, unless `CACHE_PROVIDER` is `none`: the framework then runs without a cache,
like with `CACHE_ENABLED=false`, and `inject(CacheService)` fails, so code running with either injects it with
`inject(CacheService, false)`, `undefined` without a provider.

```ts
import { inject } from '@appweaver/core';
import { CacheService } from '@appweaver/core';

const cacheService = inject(CacheService);
```

#### `cacheService.getCachedValue<T>(key)`

Returns the cached value or `null`. Logs a debug message on hit.

```ts
const result = await cacheService.getCachedValue<Product[]>('products:all');
```

#### `cacheService.addToCache(key, value, ttl?, replace?)`

Stores a value only if the key does not already exist. Pass `replace: true` to overwrite. Returns `false` if the key
existed and `replace` was not set.

| Parameter | Type      | Default | Description                     |
| --------- | --------- | ------- | ------------------------------- |
| `key`     | `string`  | —       | Cache key                       |
| `value`   | `any`     | —       | Value to store                  |
| `ttl`     | `number`  | config  | TTL in milliseconds             |
| `replace` | `boolean` | `false` | Overwrite if key already exists |

```ts
await cacheService.addToCache('products:all', products, 60_000);
// Overwrite an existing entry:
await cacheService.addToCache('products:all', updated, 60_000, true);
```

#### `cacheService.removeCachedValue(key)`

Removes a single cached entry. Returns `true` if removed.

```ts
await cacheService.removeCachedValue('products:all');
```

#### `cacheService.invalidateCache(modelName, action)`

Expires cache entries related to a model based on `CACHE_INVALIDATION_STRATEGY`. Called automatically by the framework
after `create`, `update`, and `delete` actions.

| Parameter   | Type                               | Description                          |
| ----------- | ---------------------------------- | ------------------------------------ |
| `modelName` | `string`                           | The resource model name              |
| `action`    | `'create' \| 'update' \| 'delete'` | The mutation that triggered eviction |

```ts
await cacheService.invalidateCache('Product', 'update');
```

#### `cacheService.buildCacheKey(data)`

Builds a structured cache key that encodes HTTP method, URL, body hash, relations, and optional user scope. A user
authenticated with an API key in the current call gets keys of their own per key (`<id>~key<keyId>`), since the scope
of a key may narrow the roles of its owner.

| Field              | Type       | Description                                     |
| ------------------ | ---------- | ----------------------------------------------- |
| `baseKey`          | `string`   | Required prefix                                 |
| `method`           | `string`   | HTTP method                                     |
| `url`              | `string`   | Request URL                                     |
| `body`             | `string`   | Stringified request body (hashed automatically) |
| `modelName`        | `string`   | Model whose relations are embedded in the key   |
| `relations`        | `string[]` | Explicit relation list; use `['*']` for all     |
| `skipInvalidation` | `boolean`  | Omit the invalidation suffix                    |
| `authUser`         | `AuthUser` | Scope the key to the user (and its API key)     |

```ts
const key = cacheService.buildCacheKey({
  baseKey: 'products',
  method: 'GET',
  url: '/api/products?page=1',
  modelName: 'Product',
  authUser: req.user
});
```

---

## Configuration

| Key                           | Type     | Default            | Description                                        |
| ----------------------------- | -------- | ------------------ | -------------------------------------------------- |
| `CACHE_ENABLED`               | `bool`   | `true`             | Enables or disables the cache globally             |
| `CACHE_PROVIDER`              | `string` | `'auto'`           | `auto`/`memory`, `none`, or a module path          |
| `CACHE_KEY_PREFIX`            | `string` | `'cache:'`         | Prefix prepended to every key                      |
| `CACHE_MAX_ITEMS`             | `int`    | `1000`             | Maximum number of entries before eviction kicks in |
| `CACHE_CACHE_MAX_SIZE`        | `string` | -                  | Maximum size used by the cache.                    |
| `CACHE_DEFAULT_TTL`           | duration | `5000`             | Default TTL, milliseconds or a duration string     |
| `CACHE_EVICTION_STRATEGY`     | `enum`   | `'lru'`            | `lru`, `lfu`, or `fifo`                            |
| `CACHE_INVALIDATION_STRATEGY` | `enum`   | `'expire-related'` | `expire-related`, `expire-all`, or `none`          |
| `CACHE_INVALIDATION_DEFERRED` | `bool`   | `false`            | Fire invalidation in the background (non-blocking) |
| `CACHE_SKIP_ON_ERROR`         | `bool`   | `true`             | Return empty results instead of failing on errors  |

The cache follows the `Memory` provider, so keep the cache of the tests in the process with:

```json
{
  "environments": {
    "test": { "memory": { "provider": "memory" } }
  }
}
```

---

## Real-world example

```ts
import { inject } from '@appweaver/core';
import { CacheService } from '@appweaver/core';

export class ProductService {
  private readonly _cache = inject(CacheService);

  async getAll(): Promise<Product[]> {
    const key = this._cache.buildCacheKey({ baseKey: 'products:all' });

    const cached = await this._cache.getCachedValue<Product[]>(key);
    if (cached) return cached;

    const products = await fetchFromDatabase();
    await this._cache.addToCache(key, products, 60_000);
    return products;
  }

  async update(id: number, data: Partial<Product>): Promise<Product> {
    const product = await updateInDatabase(id, data);
    await this._cache.invalidateCache('Product', 'update');
    return product;
  }
}
```
