import {
  Cache as CommonCache,
  CacheEntryMeta,
  CacheEvictionStrategy,
  createLogger,
  ErrorCode,
  isAppweaverError,
  Memory
} from '@appweaver/common';
import { cacheConfig } from './cache-config';
import { EvictionIndex } from './eviction';
import { FifoEvictionIndex } from './eviction';
import { LfuEvictionIndex } from './eviction';
import { LruEvictionIndex } from './eviction';

const logger = createLogger('cache');

export abstract class Cache extends CommonCache {
  /** @internal */
  private readonly _entryMeta: Map<string, CacheEntryMeta> = new Map();
  /** @internal */
  private readonly _evictionIndex: EvictionIndex = this.createEvictionIndex();
  /** @internal */
  private readonly _maxSizeBytes: number = cacheConfig.MAX_SIZE ?? 0;
  /** @internal */
  private _unavailable: boolean = false;
  /** @internal */
  private _stale: boolean = false;
  /** @internal */
  private _recovery?: Promise<void>;

  protected constructor(private readonly _memory: Memory) {
    super();
  }

  public async onInit(): Promise<void> {
    if (cacheConfig.ENABLED && cacheConfig.CLEAN_START) {
      if (this._memory.isAvailable()) {
        await this.deleteMatching();
      } else {
        // Cleaned on the first use once the memory connects
        this._stale = true;
      }
    }
  }

  public async get<T>(key: string): Promise<T | null> {
    return this.guard(null, () => this.readEntry<T>(key));
  }

  public async set(key: string, value: any, ttl?: number): Promise<boolean> {
    return this.guard(false, () => this.writeEntry(key, value, ttl));
  }

  public async has(key: string): Promise<boolean> {
    return this.guard(false, () => this._memory.has(this.addPrefix(key)));
  }

  public async delete(key: string): Promise<boolean> {
    return this.guard(false, () => this.removeEntry(key));
  }

  public async deleteMatching(pattern: string = '*'): Promise<number> {
    return this.guard(0, () => this.deleteEntries(pattern));
  }

  public async keys(pattern: string = '*'): Promise<string[]> {
    return this.guard([], async () => {
      const prefixedPattern = this.addPrefix(pattern);
      const prefixedKeys = await this._memory.keys(prefixedPattern);
      return prefixedKeys;
    });
  }

  /**
   * Runs a memory action. With `CACHE_SKIP_ON_ERROR` it falls back to the given
   * value while the memory is unavailable or failing, so callers keep working
   * without the cache, otherwise the error is thrown. Entries written before an
   * outage may miss invalidations made during it, so the whole cache is cleared
   * once the memory is available again. A value no memory can store is thrown,
   * the error of its caller and not an outage.
   *
   * @internal
   */
  private async guard<T>(fallback: T, action: () => Promise<T>): Promise<T> {
    if (!cacheConfig.SKIP_ON_ERROR) {
      return this.run(action);
    }

    if (!this._memory.isAvailable()) {
      this.markUnavailable();
      return fallback;
    }

    try {
      return await this.run(action);
    } catch (error) {
      if (isAppweaverError(error) && error.is(ErrorCode.MemoryValueInvalid)) {
        throw error;
      }
      this.markUnavailable(error);
      return fallback;
    }
  }

  /** @internal */
  private async run<T>(action: () => Promise<T>): Promise<T> {
    if (this._stale) {
      await this.recover();
    }
    return action();
  }

  /** @internal */
  private markUnavailable(error?: unknown): void {
    this._stale = true;
    if (!this._unavailable) {
      this._unavailable = true;
      logger.error(error, 'Cache is unavailable, continuing without it');
    }
  }

  /** @internal */
  private recover(): Promise<void> {
    this._recovery ??= this.deleteEntries('*')
      .then(() => {
        for (const prefixedKey of this._entryMeta.keys()) {
          this._evictionIndex.remove(prefixedKey);
        }
        this._entryMeta.clear();
        this._stale = false;

        if (this._unavailable) {
          this._unavailable = false;
          logger.info('Cache is available again, cleared stale entries');
        }
      })
      .finally(() => {
        this._recovery = undefined;
      });
    return this._recovery;
  }

  /** @internal */
  private async readEntry<T>(key: string): Promise<T | null> {
    const prefixedKey = this.addPrefix(key);

    const data = await this._memory.get<T>(prefixedKey);

    // A cached `0`, `false` or `''` is an entry too, kept in the eviction index
    if (data !== null && data !== undefined) {
      const keyMeta = this._entryMeta.get(prefixedKey);
      const now = Date.now();
      const count = keyMeta?.usedCount ?? 0;
      const updatedMeta: CacheEntryMeta = {
        ...(keyMeta || {
          key,
          createdAt: now,
          sizeBytes: await this._memory.sizeBytes(prefixedKey)
        }),
        usedCount: count + 1,
        lastUsedAt: now
      };
      this._entryMeta.set(prefixedKey, updatedMeta);
      this._evictionIndex.touch(prefixedKey, updatedMeta);
    } else if (this._entryMeta.has(prefixedKey)) {
      // Remove key from meta and index storage if it does not exist memory
      this._entryMeta.delete(prefixedKey);
      this._evictionIndex.remove(prefixedKey);
    }

    return data;
  }

  /** @internal */
  private async writeEntry(
    key: string,
    value: any,
    ttl?: number
  ): Promise<boolean> {
    const prefixedKey = this.addPrefix(key);
    const expireMs = ttl === 0 ? undefined : (ttl ?? cacheConfig.DEFAULT_TTL);

    await this.evictExcessEntries();

    const result = await this._memory.set(prefixedKey, value, expireMs);
    const sizeBytes = await this._memory.sizeBytes(prefixedKey);

    const now = Date.now();
    const meta: CacheEntryMeta = {
      key,
      sizeBytes,
      usedCount: 0,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: expireMs ? now + expireMs : undefined
    };

    this._entryMeta.set(prefixedKey, meta);
    this._evictionIndex.add(prefixedKey, meta);

    await this.ensureMemoryLimit();

    return result;
  }

  /** @internal */
  private async removeEntry(key: string): Promise<boolean> {
    const prefixedKey = this.addPrefix(key);

    const result = await this._memory.delete(prefixedKey);
    this._entryMeta.delete(prefixedKey);
    this._evictionIndex.remove(prefixedKey);

    return result;
  }

  /** @internal */
  private async deleteEntries(pattern: string): Promise<number> {
    const prefixedPattern = this.addPrefix(pattern);
    const prefixedKeys = await this._memory.keys(prefixedPattern);

    await this._memory.deleteMatching(prefixedPattern);

    for (const prefixedKey of prefixedKeys) {
      this._entryMeta.delete(prefixedKey);
      this._evictionIndex.remove(prefixedKey);
    }

    return prefixedKeys.length;
  }

  /** @internal */
  private async evictExcessEntries(): Promise<void> {
    const now = Date.now();

    // Delete expired entries metadata first, underlying memory implementation
    // should have already removed cached values
    for (const [prefixedKey, meta] of this._entryMeta.entries()) {
      if (meta.expiresAt && meta.expiresAt < now) {
        this._entryMeta.delete(prefixedKey);
        this._evictionIndex.remove(prefixedKey);
      }
    }

    // Calculate the number of entries that should be evicted, plus one is added
    // because this method is called before adding new cache entry
    const excessItemsCount = this._entryMeta.size - cacheConfig.MAX_ITEMS + 1;
    if (excessItemsCount <= 0) {
      return;
    }

    const candidateKeys = this._evictionIndex.evictionCandidates(
      excessItemsCount,
      now,
      cacheConfig.EVICTION_GRACE_PERIOD
    );

    const evictActions = candidateKeys.map((key) => this.delete(key));

    if (cacheConfig.EVICTION_DEFERRED) {
      Promise.all(evictActions).catch((error) => {
        logger.error(error, 'Cache eviction error');
      });
    } else {
      await Promise.all(evictActions);
    }
  }

  /** @internal */
  private async ensureMemoryLimit(): Promise<void> {
    if (!this._maxSizeBytes) {
      return;
    }

    if (cacheConfig.EVICTION_DEFERRED) {
      this.runEnsureMemoryLimit().catch((error) => {
        logger.error(error, 'Cache memory limit eviction error');
      });
      return;
    }

    await this.runEnsureMemoryLimit();
  }

  /** @internal */
  private async runEnsureMemoryLimit(): Promise<void> {
    if (!this._maxSizeBytes) {
      return;
    }

    const now = Date.now();

    let currentSizeBytes = [...this._entryMeta.values()]
      .map((e) => e.sizeBytes ?? 0)
      .reduce((a, b) => a + b, 0);

    // Evict candidates incrementally until memory usage falls within the limit
    while (currentSizeBytes > this._maxSizeBytes) {
      const candidateKeys = this._evictionIndex.evictionCandidates(
        10,
        now,
        cacheConfig.EVICTION_GRACE_PERIOD
      );

      if (candidateKeys.length === 0) {
        break;
      }

      const keysToEvict: string[] = [];

      for (const candidateKey of candidateKeys) {
        keysToEvict.push(candidateKey);
        currentSizeBytes -= this._entryMeta.get(candidateKey)?.sizeBytes ?? 0;

        // Skip eviction of the rest of candidates when memory usage falls
        // within the configured limit
        if (currentSizeBytes <= this._maxSizeBytes) {
          break;
        }
      }

      const evictActions = keysToEvict.map((key) => this.delete(key));
      await Promise.all(evictActions);
    }
  }

  /** @internal */
  private addPrefix(key: string): string {
    const prefix = cacheConfig.KEY_PREFIX;
    if (key.startsWith(prefix)) {
      return key;
    }
    return `${prefix}${key}`;
  }

  /** @internal */
  private createEvictionIndex(): EvictionIndex {
    switch (cacheConfig.EVICTION_STRATEGY) {
      case CacheEvictionStrategy.LRU:
        return new LruEvictionIndex();
      case CacheEvictionStrategy.LFU:
        return new LfuEvictionIndex();
      case CacheEvictionStrategy.FIFO:
        return new FifoEvictionIndex();
    }
  }
}
