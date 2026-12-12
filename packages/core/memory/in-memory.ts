import { setTimeout } from 'node:timers/promises';
import {
  ErrorCode,
  HealthCheckResult,
  Memory,
  uuidv4,
  LockError,
  serializeMemoryValue
} from '@appweaver/common';
import { memoryConfig } from './memory-config';

type StorageEntry = {
  value: string;
  expiresAt?: number;
};

type LockEntry = {
  value: string;
  expiresAt: number;
};

/** The least time between two sweeps of the expired entries and locks, so a write never scans them all. */
const SWEEP_INTERVAL = 1000;

export class InMemory extends Memory {
  /** @internal */
  private readonly _storage: Map<string, StorageEntry> = new Map();
  /** @internal */
  private readonly _locks: Map<string, LockEntry> = new Map();
  /** @internal */
  private readonly _maxSizeBytes: number = memoryConfig.MAX_SIZE ?? 0;
  /** @internal */
  private _approximatedSize: number = 0;
  /** The bytes of the held locks, counted toward `memory.maxSize`. @internal */
  private _locksSize: number = 0;
  /** @internal */
  private _nextSweepAt: number = 0;

  public async onInit(): Promise<void> {
    await this.connect();
  }

  public async onDestroy(): Promise<void> {
    await this.disconnect();
  }

  public async connect(): Promise<void> {
    // no-op
  }

  public async disconnect(): Promise<void> {
    // no-op
  }

  public createClient(): undefined {
    // no-op
  }

  public async get<T = any>(key: string): Promise<T | null> {
    const entry = this._storage.get(key);

    if (!entry) {
      return null;
    }

    if (isExpired(entry)) {
      await this.delete(key);
      return null;
    }

    return JSON.parse(entry.value) as T;
  }

  public async set(key: string, value: any, ttl?: number): Promise<boolean> {
    const jsonValue = serializeMemoryValue(key, value);
    this.sweepExpired();

    const expiresAt = ttl ? Date.now() + ttl : undefined;

    // Removed first, so its size is not counted twice and it moves to the end of the eviction order. Without awaiting,
    // so a concurrent set of the key cannot store its entry in between and have it replaced uncounted
    const previous = this._storage.get(key);
    if (previous) {
      this.deleteEntry(key, previous);
    }
    this._storage.set(key, {
      value: jsonValue,
      expiresAt
    });

    this._approximatedSize += Buffer.byteLength(jsonValue, 'utf8');

    await this.evictOverMaxSize();

    return true;
  }

  public async has(key: string): Promise<boolean> {
    const entry = this._storage.get(key);
    if (entry && isExpired(entry)) {
      await this.delete(key);
      return false;
    }
    return entry !== undefined;
  }

  public async delete(key: string): Promise<boolean> {
    const entry = this._storage.get(key);
    if (!entry) {
      return false;
    }

    this.deleteEntry(key, entry);

    return true;
  }

  public async deleteMatching(pattern: string = '*'): Promise<number> {
    const keys = await this.keys(pattern);

    const removeActions = keys.map((key) => this.delete(key));
    const results = await Promise.allSettled(removeActions);

    return results.filter((r) => r.status === 'fulfilled' && r.value).length;
  }

  public async keys(pattern: string = '*'): Promise<string[]> {
    const matchingKeys: string[] = [];

    // Convert glob pattern to regex
    const regexPattern = pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');

    const regex = new RegExp(`^${regexPattern}$`);

    for (const [key, entry] of Array.from(this._storage)) {
      if (isExpired(entry)) {
        await this.delete(key);
        continue;
      }

      if (regex.test(key)) {
        matchingKeys.push(key);
      }
    }

    return matchingKeys;
  }

  public async sizeBytes(key: string): Promise<number | null> {
    const entry = this._storage.get(key);
    return entry ? Buffer.byteLength(entry.value, 'utf8') : null;
  }

  public async lock(
    resource: string,
    lockConfig: {
      expireMs?: number;
      retryCount?: number;
      retryDelay?: number;
    } = {}
  ): Promise<{ release: () => Promise<boolean> }> {
    const expireMs = lockConfig.expireMs ?? 5000;
    const retryCount = lockConfig.retryCount ?? 10;
    const retryDelay = lockConfig.retryDelay ?? 200;

    const resourceKey = `lock:${resource}`;
    const lockValue = uuidv4();
    let retries = 0;

    do {
      this.sweepExpired();

      // Try to acquire lock (NX semantics - only set if not exists)
      const existingLock = this._locks.get(resourceKey);

      // Check if the existing lock is expired
      if (existingLock && existingLock.expiresAt < Date.now()) {
        this.deleteLock(resourceKey);
      }

      // Try to acquire
      if (!this._locks.has(resourceKey)) {
        this._locks.set(resourceKey, {
          value: lockValue,
          expiresAt: Date.now() + expireMs
        });
        this._locksSize += lockSize(resourceKey, lockValue);
        await this.evictOverMaxSize();

        return {
          release: async () => {
            // Only release if the lock value matches
            const currentLock = this._locks.get(resourceKey);
            if (currentLock && currentLock.value === lockValue) {
              this.deleteLock(resourceKey);
              return true;
            }
            return false;
          }
        };
      }

      retries++;
      // No wait after the last attempt, a lock taken with no retries fails at once
      if (retries < retryCount) {
        await setTimeout(retryDelay);
      }
    } while (retries < retryCount);

    throw new LockError(
      ErrorCode.LockNotAcquired,
      'Unable to acquire lock on requested resource'
    );
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    return { success: true };
  }

  /**
   * Removes the expired entries and locks, at most once per {@link SWEEP_INTERVAL}, so the cost of a sweep is spread
   * over the writes instead of paid by each. An expired entry read before is removed by the read.
   *
   * @internal
   */
  private sweepExpired(): void {
    const now = Date.now();
    if (now < this._nextSweepAt) {
      return;
    }
    this._nextSweepAt = now + SWEEP_INTERVAL;

    for (const [key, entry] of Array.from(this._storage)) {
      if (entry.expiresAt && entry.expiresAt < now) {
        this.deleteEntry(key, entry);
      }
    }
    for (const [key, lock] of Array.from(this._locks)) {
      if (lock.expiresAt < now) {
        this.deleteLock(key);
      }
    }
  }

  /**
   * Removes the oldest entries while the entries and the locks exceed `memory.maxSize`. A held lock is never evicted,
   * so the locks alone may exceed it.
   *
   * @internal
   */
  private async evictOverMaxSize(): Promise<void> {
    if (!this._maxSizeBytes) {
      return;
    }
    while (this._approximatedSize + this._locksSize > this._maxSizeBytes) {
      const oldestKey = this._storage.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      await this.delete(oldestKey);
    }
  }

  /** @internal */
  private deleteEntry(key: string, entry: StorageEntry): void {
    this._storage.delete(key);
    this._approximatedSize = Math.max(
      0,
      this._approximatedSize - Buffer.byteLength(entry.value, 'utf8')
    );
  }

  /** @internal */
  private deleteLock(key: string): void {
    const lock = this._locks.get(key);
    if (lock && this._locks.delete(key)) {
      this._locksSize = Math.max(
        0,
        this._locksSize - lockSize(key, lock.value)
      );
    }
  }
}

function isExpired(entry: StorageEntry): boolean {
  return entry.expiresAt !== undefined && entry.expiresAt < Date.now();
}

/** The bytes a lock takes, its key and its value. */
function lockSize(key: string, value: string): number {
  return Buffer.byteLength(key, 'utf8') + Buffer.byteLength(value, 'utf8');
}
