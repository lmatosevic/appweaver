import { ConfigurationError, ErrorCode } from '@appweaver/common';
import { parseRedisUrl } from '../redis-url';

describe('parseRedisUrl', () => {
  test.each([
    [
      'redis://user:pass@cache:6380/2',
      { username: 'user', password: 'pass', host: 'cache', port: 6380, db: 2 }
    ],
    [
      'redis://secret@cache:6379',
      { password: 'secret', host: 'cache', port: 6379 }
    ],
    ['redis://cache', { host: 'cache', port: 6379 }],
    ['redis://cache:6379/', { host: 'cache', port: 6379, db: undefined }],
    ['redis://:6379/1', { host: 'localhost', port: 6379, db: 1 }],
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
    ['REDIS://cache', { host: 'cache', port: 6379 }],
    ['redis://[::1]:6379', { host: '::1', port: 6379 }],
    // The raw characters of the passwords 3.2.0 read
    [
      'redis://:pa/ss@cache:6379/3',
      { password: 'pa/ss', host: 'cache', port: 6379, db: 3 }
    ],
    ['redis://:pa#ss@cache:6379', { password: 'pa#ss', host: 'cache' }],
    ['redis://:pa?ss@cache:6379', { password: 'pa?ss', host: 'cache' }],
    ['redis://:p@ss@cache', { password: 'p@ss', host: 'cache' }],
    [
      'redis://user:pa:ss@cache',
      { username: 'user', password: 'pa:ss', host: 'cache' }
    ],
    [
      'redis://cache:6379/0?family=6&connectTimeout=500#ignored',
      { host: 'cache', db: 0, family: 6, connectTimeout: '500' }
    ],
    ['redis://cache/4?db=5', { host: 'cache', db: 4 }]
  ])('reads %s', (url, expected) => {
    expect(parseRedisUrl(url)).toMatchObject(expected);
  });

  test('adds no credentials and no TLS to a URL without them', () => {
    const options = parseRedisUrl('redis://cache');

    expect(options.username).toBeUndefined();
    expect(options.password).toBeUndefined();
    expect(options).not.toHaveProperty('tls');
  });

  test.each([
    ['not-a-url', 'must start with redis:// or rediss://'],
    ['http://cache:6379', 'must start with redis:// or rediss://'],
    ['cache:6379', 'must start with redis:// or rediss://'],
    ['redis://cache:port', 'must be redis://'],
    ['redis://cache:6379/zero', 'must be redis://'],
    ['redis://::1:6379', 'must be redis://'],
    ['redis://ca che:6379', 'must be redis://'],
    ['redis://cache:65536', 'must have a port from 0 to 65535'],
    ['redis://:50%off@cache', 'must percent-encode the credentials'],
    ['redis://user%:secret@cache', 'must percent-encode the credentials']
  ])('refuses %s, naming the config key', (url, reason) => {
    let error: unknown;
    try {
      parseRedisUrl(url);
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(ConfigurationError);
    expect((error as ConfigurationError).code).toBe(
      ErrorCode.ConfigurationInvalid
    );
    expect((error as Error).message).toContain(
      'MEMORY_REDIS_URL (config.memory.redis.url)'
    );
    expect((error as Error).message).toContain(reason);
  });

  test.each([
    'redis://:hunter2%zz@cache',
    'redis://:hunter2@cache:99999',
    'redis://:hunter2@cache/db'
  ])('never puts the password of %s in the error', (url) => {
    const error = (() => {
      try {
        parseRedisUrl(url);
      } catch (e) {
        return e as ConfigurationError;
      }
    })();

    expect(error).toBeInstanceOf(ConfigurationError);
    expect(error!.message).not.toContain('hunter2');
    expect(JSON.stringify(error!.details)).not.toContain('hunter2');
  });
});
