import {
  HealthCheckConfig,
  HealthCheckResult,
  IHealthCheck,
  OnDestroy,
  OnInit
} from '../interfaces';
import { HEALTH_CHECK, LIFECYCLE } from '../constants';
import { ErrorCode } from '../errors/error-code';
import { MemoryError } from '../errors/module-errors';

/**
 * The JSON a memory stores for a value, the format of every driver, so other processes and tools read it as it is.
 * A value JSON cannot hold (a circular reference, a BigInt, `undefined` or a function) fails instead of being
 * stored changed: an application storing an object graph turns it into JSON itself.
 *
 * @param {string} key - The key the value is stored under, named by the error.
 * @param {unknown} value - The value to store.
 * @return {string} The JSON of the value.
 * @throws {MemoryError} `MEMORY_VALUE_INVALID` for a value JSON cannot hold.
 */
export function serializeMemoryValue(key: string, value: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch (error) {
    throw new MemoryError(
      ErrorCode.MemoryValueInvalid,
      `The value of the memory key ${key} is not JSON: ${(error as Error).message}`,
      { key },
      { cause: error }
    );
  }
  if (json === undefined) {
    throw new MemoryError(
      ErrorCode.MemoryValueInvalid,
      `The value of the memory key ${key} is not JSON: ${typeof value}`,
      { key }
    );
  }
  return json;
}

/**
 * A key-value store with locks, kept in the process (`memory`) or on a server shared by the processes (`redis`). The
 * memory of a server also creates the clients of its connection, i.e. for the BullMQ queue and the rate limit.
 */
export abstract class Memory<Options = any, Client = any>
  implements IHealthCheck, OnInit, OnDestroy
{
  static [LIFECYCLE] = true;
  static [HEALTH_CHECK] = true;

  abstract onInit(): Promise<void>;

  abstract onDestroy(): Promise<void>;

  /** Establishes the underlying connection. */
  abstract connect(): Promise<void>;

  /** Closes the underlying connection. */
  abstract disconnect(): Promise<void>;

  /**
   * Creates a client of the underlying connection, i.e. an IoRedis client, or returns `undefined` for a memory kept in
   * the process.
   *
   * @param {Object} options - Provider-specific client options.
   */
  abstract createClient(options?: Options): Client | undefined;

  /**
   * Retrieves a value by key.
   *
   * @param {string} key - The key to look up.
   * @return The stored value, or `null` if not found.
   */
  abstract get<T = any>(key: string): Promise<T | null>;

  /**
   * Stores a value under the given key.
   *
   * @param {string} key - The key to store under.
   * @param {Object} value - The value to store, as JSON (see {@link serializeMemoryValue}).
   * @param {number} [ttl] - Optional time-to-live in milliseconds.
   * @return `true` if stored successfully, `false` otherwise.
   * @throws {MemoryError} `MEMORY_VALUE_INVALID` for a value JSON cannot hold.
   */
  abstract set(key: string, value: any, ttl?: number): Promise<boolean>;

  /**
   * Checks whether a key exists.
   *
   * @param {string} key - The key to check.
   */
  abstract has(key: string): Promise<boolean>;

  /**
   * Removes the value for the given key.
   *
   * @param {string} key - The key to remove.
   * @return `true` if the key was removed, `false` otherwise.
   */
  abstract delete(key: string): Promise<boolean>;

  /**
   * Removes all entries matching the given key pattern.
   *
   * @param {string} [pattern] - Optional glob pattern to filter keys, matching every key by default.
   * @return The number of entries removed.
   */
  abstract deleteMatching(pattern?: string): Promise<number>;

  /**
   * Returns all keys matching the given pattern.
   *
   * @param {string} [pattern] - Optional glob pattern to filter keys, matching every key by default.
   * @return {Promise<string[]>} The keys matching the pattern.
   */
  abstract keys(pattern?: string): Promise<string[]>;

  /**
   * Calculates the size of a value associated with the provided key in bytes.
   *
   * @param {string} key - The key whose corresponding value's size in bytes needs to be determined.
   * @return {Promise<number>} A promise that resolves to the size of the value in bytes.
   */
  abstract sizeBytes(key: string): Promise<number | null>;

  /**
   * Acquires a lock on a specified resource with optional configuration for expiration and retries.
   *
   * @param {string} resource - The name or identifier of the resource to be locked.
   * @param {Object} [lockConfig] - Optional configuration for the lock behavior.
   * @param {number} [lockConfig.expireMs] - The time, in milliseconds, before the lock automatically expires.
   * @param {number} [lockConfig.retryCount] - The number of times to retry acquiring the lock if it is unavailable.
   * @param {number} [lockConfig.retryDelay] - The delay, in milliseconds, between retry attempts.
   * @return {Promise<{release: () => Promise<boolean>}>} A promise that resolves to an object containing a function to
   * release the lock.
   */
  abstract lock(
    resource: string,
    lockConfig?: {
      expireMs?: number;
      retryCount?: number;
      retryDelay?: number;
    }
  ): Promise<{ release: () => Promise<boolean> }>;

  abstract checkHealth(): Promise<HealthCheckResult>;

  /**
   * Reports whether the memory can currently serve requests. Implementations
   * backed by a remote connection return `false` while it is down, so callers
   * can skip it instead of waiting for a failure.
   *
   * @return {boolean} `true` if the memory is available, `false` otherwise.
   */
  public isAvailable(): boolean {
    return true;
  }

  public checkHealthConfig(): HealthCheckConfig {
    return { name: 'memory' };
  }
}
