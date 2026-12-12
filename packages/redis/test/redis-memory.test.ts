jest.mock('ioredis', () => {
  const { EventEmitter } = jest.requireActual('node:events');

  // An in-memory stand-in of the ioredis client, holding the keys in a map
  class Redis extends EventEmitter {
    static instances: Redis[] = [];
    status = 'ready';
    store = new Map<string, string>();
    connect = jest.fn(async () => {});
    quit = jest.fn(async () => 'OK');
    disconnect = jest.fn();
    // Fails every command sent through it, as Redis not answering
    sendCommand = jest.fn((command: any) => {
      command.reject(new Error('Command timed out'));
      return command.promise;
    });
    ping = jest.fn(async () => 'PONG');
    memory = jest.fn(async () => 42);
    get = jest.fn(async (key: string) => this.store.get(key) ?? null);
    exists = jest.fn(async (key: string) => (this.store.has(key) ? 1 : 0));
    set = jest.fn(async (key: string, value: string, ...args: any[]) => {
      if (args.includes('NX') && this.store.has(key)) {
        return null;
      }
      this.store.set(key, value);
      return 'OK';
    });
    del = jest.fn(
      async (...keys: string[]) =>
        keys.filter((key) => this.store.delete(key)).length
    );

    constructor(public options: any) {
      super();
      Redis.instances.push(this);
    }

    scanStream() {
      const stream = new EventEmitter();
      stream.pause = () => undefined;
      stream.resume = () => undefined;
      process.nextTick(() => {
        stream.emit('data', [...this.store.keys()]);
        stream.emit('end');
      });
      return stream;
    }

    defineCommand(name: string) {
      (this as any)[name] = jest.fn(async (key: string, value: string) =>
        this.store.get(key) === value ? Number(this.store.delete(key)) : 0
      );
    }
  }

  return { ...jest.requireActual('ioredis'), Redis };
});

import { Command, Redis as RedisClient } from 'ioredis';
import * as common from '@appweaver/common';
import { ErrorCode, createLogger } from '@appweaver/common';
import { RedisMemory } from '../redis-memory';

const logger = createLogger('memory');

const clients = () => (RedisClient as any).instances as any[];

describe('redis-memory', () => {
  let redis: RedisMemory;
  let client: any;

  beforeEach(() => {
    clients().length = 0;
    redis = new RedisMemory();
    client = clients()[0];
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete (common as any).configOverrides.MEMORY_REDIS_URL;
    delete (common as any).configOverrides.MEMORY_REDIS_COMMAND_TIMEOUT;
  });

  const failCommands = async (times: number) => {
    for (let i = 0; i < times; i++) {
      await client.sendCommand(new Command('get', ['key'])).catch(() => {});
    }
  };

  describe('constructor', () => {
    test.each([
      [
        'redis://user:pass@cache:6380/2',
        { username: 'user', password: 'pass', host: 'cache', port: 6380, db: 2 }
      ],
      [
        'redis://secret@cache:6379',
        { password: 'secret', host: 'cache', port: 6379 }
      ],
      // The port and the TLS of the URLs ioredis reads for the pub/sub
      ['redis://cache', { host: 'cache', port: 6379 }],
      [
        'rediss://default:p%40ss@cache.example.com:6380/1',
        {
          username: 'default',
          password: 'p@ss',
          host: 'cache.example.com',
          port: 6380,
          db: 1,
          tls: {}
        }
      ],
      ['redis://[::1]:6379', { host: '::1', port: 6379 }],
      ['redis://:pa/ss@cache:6379', { password: 'pa/ss', host: 'cache' }]
    ])('parses the connection URL %s', (url, expected) => {
      (common as any).configOverrides.MEMORY_REDIS_URL = url;

      new RedisMemory();

      expect(clients()[1].options).toMatchObject(expected);
      expect(clients()[1].options.connectionName).toBe('appweaver');
    });

    test.each(['not-a-url', 'http://cache:6379', 'redis://:50%off@cache'])(
      'refuses the connection URL %s instead of connecting to localhost',
      (url) => {
        (common as any).configOverrides.MEMORY_REDIS_URL = url;

        expect(() => new RedisMemory()).toThrow(
          expect.objectContaining({
            code: ErrorCode.ConfigurationInvalid,
            message: expect.stringContaining('MEMORY_REDIS_URL')
          })
        );
        expect(clients()).toHaveLength(1);
      }
    );
  });

  describe('createClient', () => {
    test('logs the first connection once', () => {
      const info = jest.spyOn(logger, 'info').mockImplementation();

      client.emit('ready');
      client.emit('ready');

      expect(info).toHaveBeenCalledTimes(1);
      expect(info).toHaveBeenCalledWith(
        "Redis connection 'appweaver' is established"
      );
      info.mockRestore();
    });

    test('logs only the first error of an outage, and the recovery', () => {
      const error = jest.spyOn(logger, 'error').mockImplementation();
      const info = jest.spyOn(logger, 'info').mockImplementation();

      client.emit('error', new Error('down'));
      client.emit('error', new Error('still down'));
      client.emit('ready');

      expect(error).toHaveBeenCalledTimes(1);
      expect(info).toHaveBeenCalledWith(
        "Redis connection 'appweaver' is restored"
      );
    });
  });

  describe('circuit breaker', () => {
    test('gives a guarded client the command timeout', () => {
      expect(client.options.commandTimeout).toBe(200);

      (common as any).configOverrides.MEMORY_REDIS_COMMAND_TIMEOUT = 0;
      redis.createClient({ connectionName: 'other' });

      expect(clients()[1].options.commandTimeout).toBeUndefined();
    });

    test('leaves an unguarded client as it is', () => {
      const unguarded: any = redis.createClient({}, false);

      expect(unguarded.options.commandTimeout).toBeUndefined();
      expect(jest.isMockFunction(unguarded.sendCommand)).toBe(true);
      expect(jest.isMockFunction(client.sendCommand)).toBe(false);
    });

    test('opens after the failed commands, making the memory unavailable', async () => {
      const error = jest.spyOn(logger, 'error').mockImplementation();

      await failCommands(5);

      expect(redis.isAvailable()).toBe(false);
      expect(error).toHaveBeenCalledWith(
        'Redis circuit breaker is open after 5 failed commands, skipping Redis for 10000 ms'
      );
      await expect(
        client.sendCommand(new Command('get', ['key']))
      ).rejects.toMatchObject({
        message: 'Redis is unavailable: Redis circuit breaker is open'
      });
    });

    test('closes once a connection is ready again', async () => {
      jest.spyOn(logger, 'error').mockImplementation();
      const info = jest.spyOn(logger, 'info').mockImplementation();
      await failCommands(5);

      client.emit('ready');

      expect(redis.isAvailable()).toBe(true);
      expect(info).toHaveBeenCalledWith('Redis circuit breaker is closed');
    });
  });

  describe('get / set', () => {
    test('stores and reads back a value as plain JSON', async () => {
      expect(await redis.set('post', { id: 1, tags: ['a'] })).toBe(true);

      expect(client.set).toHaveBeenCalledWith('post', '{"id":1,"tags":["a"]}');

      expect(await redis.get('post')).toEqual({ id: 1, tags: ['a'] });
      expect(await redis.get('missing')).toBeNull();
    });

    test('expires a value after the given TTL', async () => {
      await redis.set('post', 1, 5000);

      expect(client.set).toHaveBeenCalledWith('post', '1', 'PX', 5000);
    });

    test('rounds a fractional TTL up to whole milliseconds', async () => {
      await redis.set('post', 1, 1500.2);

      expect(client.set).toHaveBeenCalledWith('post', '1', 'PX', 1501);
    });
  });

  describe('has / delete / deleteMatching', () => {
    test('checks and deletes the keys', async () => {
      await redis.set('a', 1);
      await redis.set('b', 2);

      expect(await redis.has('a')).toBe(true);
      expect(await redis.delete('a')).toBe(true);
      expect(await redis.has('a')).toBe(false);
      expect(await redis.keys()).toEqual(['b']);
      expect(await redis.deleteMatching()).toBe(1);
      expect(await redis.deleteMatching()).toBe(0);
    });

    test('deletes many keys in batches', async () => {
      for (let i = 0; i < 2500; i++) {
        client.store.set(`key:${i}`, '1');
      }

      expect(await redis.deleteMatching()).toBe(2500);
      expect(client.del).toHaveBeenCalledTimes(3);
      expect(client.del.mock.calls[0]).toHaveLength(1000);
      expect(client.store.size).toBe(0);
    });
  });

  describe('lock', () => {
    test('acquires a lock and releases it once', async () => {
      const lock = await redis.lock('job');

      expect(client.store.has('lock:job')).toBe(true);
      expect(await lock.release()).toBe(true);
      expect(await lock.release()).toBe(false);
    });

    test('fails after the retries of a lock that is held', async () => {
      await redis.lock('job');

      await expect(
        redis.lock('job', { retryCount: 2, retryDelay: 1 })
      ).rejects.toMatchObject({ code: ErrorCode.LockNotAcquired });
      expect(client.set).toHaveBeenCalledTimes(3);
    });

    test('fails at once without retries', async () => {
      await redis.lock('job');
      const start = Date.now();

      await expect(
        redis.lock('job', { retryCount: 0, retryDelay: 1000 })
      ).rejects.toMatchObject({ code: ErrorCode.LockNotAcquired });
      expect(Date.now() - start).toBeLessThan(500);
    });

    test('expires a lock after whole milliseconds', async () => {
      await redis.lock('job', { expireMs: 999.5 });

      expect(client.set).toHaveBeenCalledWith(
        'lock:job',
        expect.any(String),
        'PX',
        1000,
        'NX'
      );
    });
  });

  describe('checkHealth', () => {
    test('reports the ping result, or its error', async () => {
      expect(await redis.checkHealth()).toEqual({ success: true });

      client.ping.mockRejectedValueOnce(new Error('Connection is closed'));

      expect(await redis.checkHealth()).toEqual({
        success: false,
        message: 'Connection is closed'
      });
    });
  });

  describe('lifecycle', () => {
    test('keeps starting while the connection fails', async () => {
      client.connect.mockRejectedValueOnce(new Error('refused'));

      await expect(redis.onInit()).resolves.toBeUndefined();
    });

    test('drops the connection a quit cannot close', async () => {
      client.quit.mockRejectedValueOnce(new Error('closed'));

      await redis.onDestroy();

      expect(client.disconnect).toHaveBeenCalled();
    });

    test('tells whether the client is ready', () => {
      expect(redis.isAvailable()).toBe(true);

      client.status = 'reconnecting';

      expect(redis.isAvailable()).toBe(false);
    });
  });
});
