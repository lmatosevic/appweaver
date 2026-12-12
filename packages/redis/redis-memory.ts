import { setTimeout } from 'node:timers/promises';
import { Redis as RedisClient, RedisOptions } from 'ioredis';
import {
  ErrorCode,
  HealthCheckConfig,
  HealthCheckResult,
  createLogger,
  Memory,
  uuidv4,
  LockError,
  serializeMemoryValue
} from '@appweaver/common';
import { CircuitBreaker } from './circuit-breaker';
import { guardClient } from './client-guard';
import { redisConfig } from './config';

const logger = createLogger('memory');

/** The most keys a `DEL` of `deleteMatching` removes at once, so it never blocks Redis nor outlives its timeout. */
const DELETE_BATCH = 1000;

/** The Lua command releasing a lock, defined on the client with `defineCommand`. */
type LockCommand = (key: string, value: string) => Promise<number>;

export class RedisMemory extends Memory<RedisOptions, RedisClient> {
  /** @internal */
  private readonly _breaker = new CircuitBreaker(
    redisConfig.CIRCUIT_BREAKER_THRESHOLD,
    redisConfig.CIRCUIT_BREAKER_COOLDOWN,
    {
      onOpen: (failures) =>
        logger.error(
          `Redis circuit breaker is open after ${failures} failed commands, ` +
            `skipping Redis for ${redisConfig.CIRCUIT_BREAKER_COOLDOWN} ms`
        ),
      onClose: () => logger.info('Redis circuit breaker is closed')
    }
  );
  /** @internal */
  private readonly _options: RedisOptions;
  /** @internal */
  private readonly _client: RedisClient;

  constructor() {
    super();
    this._options = this.parseConnectionUrl(redisConfig.URL);
    // Commands fail right away while disconnected instead of queueing, so the
    // callers can fall back without waiting for the reconnection
    this._client = this.createClient({
      connectionName: 'appweaver',
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1
    });
  }

  public async onInit(): Promise<void> {
    try {
      await this.connect();
    } catch {
      // Logged by the connection monitor, the client keeps reconnecting
    }
  }

  public async onDestroy(): Promise<void> {
    await this.disconnect();
  }

  /**
   * Creates a client of the Redis connection, guarded by the command timeout
   * and the circuit breaker unless `guarded` is false (blocking commands).
   */
  public createClient(
    options: RedisOptions = {},
    guarded: boolean = true
  ): RedisClient {
    const client = new RedisClient({
      ...this._options,
      ...(guarded
        ? { commandTimeout: redisConfig.COMMAND_TIMEOUT || undefined }
        : {}),
      ...options
    });
    this.monitorConnection(client);
    return guarded ? guardClient(client, this._breaker) : client;
  }

  public async connect(): Promise<void> {
    await this._client.connect();
  }

  public async disconnect(): Promise<void> {
    try {
      await this._client.quit();
    } catch {
      // Stops the reconnection of a connection that is down
      this._client.disconnect();
    }
  }

  public async get<T = any>(key: string): Promise<T | null> {
    const value = await this._client.get(key);
    return value ? (JSON.parse(value) as T) : null;
  }

  public async set(key: string, value: any, ttl?: number): Promise<boolean> {
    const jsonValue = serializeMemoryValue(key, value);
    // PX takes whole milliseconds only
    const result = ttl
      ? await this._client.set(key, jsonValue, 'PX', Math.ceil(ttl))
      : await this._client.set(key, jsonValue);
    return result === 'OK';
  }

  public async has(key: string): Promise<boolean> {
    const result = await this._client.exists(key);
    return result === 1;
  }

  public async delete(key: string): Promise<boolean> {
    const result = await this._client.del(key);
    return result > 0;
  }

  public async deleteMatching(pattern: string = '*'): Promise<number> {
    const keys = await this.keys(pattern);
    let deleted = 0;
    // In batches: the arguments of one call overflow the stack past ~100k keys
    for (let i = 0; i < keys.length; i += DELETE_BATCH) {
      deleted += await this._client.del(...keys.slice(i, i + DELETE_BATCH));
    }
    return deleted;
  }

  public async keys(pattern: string = '*'): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const stream = this._client.scanStream({
        match: pattern,
        count: 10000
      });

      const keysSet = new Set<string>();

      stream.on('data', (keys) => {
        stream.pause();
        keys.forEach((key: string) => keysSet.add(key));
        stream.resume();
      });

      stream.on('end', () => {
        resolve([...keysSet]);
      });

      stream.on('error', reject);
    });
  }

  public async sizeBytes(key: string): Promise<number | null> {
    return this._client.memory('USAGE', key);
  }

  public async lock(
    resource: string,
    lockConfig: {
      expireMs?: number;
      retryCount?: number;
      retryDelay?: number;
    } = {}
  ): Promise<{ release: () => Promise<boolean> }> {
    const redisLock = new RedisLock(
      this._client,
      resource,
      lockConfig.expireMs,
      lockConfig.retryCount,
      lockConfig.retryDelay
    );
    return await redisLock.lock();
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    try {
      const result = await this._client.ping();
      return { success: result === 'PONG' };
    } catch (e) {
      return { success: false, message: (e as Error).message };
    }
  }

  public isAvailable(): boolean {
    return this._client.status === 'ready' && !this._breaker.isOpen();
  }

  public checkHealthConfig(): HealthCheckConfig {
    return { name: 'redis' };
  }

  /** @internal */
  private monitorConnection(client: RedisClient): void {
    const name = client.options.connectionName ?? 'redis';
    let connected = false;
    let lost = false;

    // Logs only the first error of an outage, the client emits one on every
    // failed reconnection attempt
    client.on('error', (error) => {
      if (!lost) {
        lost = true;
        logger.error(
          error,
          `Redis connection '${name}' is down, reconnecting in background`
        );
      }
    });

    client.on('ready', () => {
      // A new connection is not affected by the failures of the old one
      this._breaker.success();
      if (lost) {
        logger.info(`Redis connection '${name}' is restored`);
      } else if (!connected) {
        logger.info(`Redis connection '${name}' is established`);
      }
      connected = true;
      lost = false;
    });
  }

  /**
   * The options of a `redis://` or `rediss://` (TLS) connection URL, reaching the server the pub/sub reaches with the
   * same URL: the port defaulting to 6379, the credentials decoded, and a user alone being the password
   * (`redis://secret@host`). A URL of another kind connects to `localhost:6379`.
   *
   * @internal
   */
  private parseConnectionUrl(url: string): RedisOptions {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { host: 'localhost', port: 6379 };
    }
    if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
      return { host: 'localhost', port: 6379 };
    }

    const user = decodeURIComponent(parsed.username);
    const secret = decodeURIComponent(parsed.password);
    const db = parsed.pathname.slice(1);

    return {
      username: secret ? user || undefined : undefined,
      password: secret || user || undefined,
      // An IPv6 address without its brackets
      host: parsed.hostname.replace(/^\[(.*)\]$/, '$1') || 'localhost',
      port: parsed.port ? parseInt(parsed.port, 10) : 6379,
      db: /^\d+$/.test(db) ? parseInt(db, 10) : undefined,
      ...(parsed.protocol === 'rediss:' ? { tls: {} } : {})
    };
  }
}

class RedisLock {
  /** @internal */
  private readonly _releaseLockCommand: string = 'releaseLock';

  constructor(
    private readonly client: RedisClient,
    private readonly resource: string,
    private readonly expireMs: number = 5000,
    private readonly retryCount: number = 10,
    private readonly retryDelay: number = 200
  ) {
    this.initReleaseLockScript();
  }

  public async lock(): Promise<{ release: () => Promise<boolean> }> {
    const resourceKey = `lock:${this.resource}`;
    const lockValue = uuidv4();
    let retries = 0;

    do {
      const result = await this.client.set(
        resourceKey,
        lockValue,
        'PX',
        Math.ceil(this.expireMs),
        'NX'
      );
      if (result === 'OK') {
        return {
          release: async () =>
            (await (this.client as unknown as Record<string, LockCommand>)[
              this._releaseLockCommand
            ](resourceKey, lockValue)) > 0
        };
      }
      retries++;
      // No wait after the last attempt, a lock taken with no retries fails at once
      if (retries < this.retryCount) {
        await setTimeout(this.retryDelay);
      }
    } while (retries < this.retryCount);

    throw new LockError(
      ErrorCode.LockNotAcquired,
      'Unable to acquire lock on requested resource'
    );
  }

  private initReleaseLockScript(): void {
    if (this._releaseLockCommand in this.client) {
      return;
    }
    this.client.defineCommand(this._releaseLockCommand, {
      numberOfKeys: 1,
      lua: 'if redis.call("get",KEYS[1]) == ARGV[1] then return redis.call("del",KEYS[1]) else return 0 end'
    });
  }
}
