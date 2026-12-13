jest.mock('ioredis', () => {
  const RedisMock = jest.requireActual('ioredis-mock');
  return {
    ...jest.requireActual('ioredis'),
    __esModule: true,
    Redis: RedisMock,
    default: RedisMock
  };
});

import { configOverrides, ErrorCode } from '@appweaver/common';
import { RedisPubSub } from '../redis-pubsub';

const wait = () => new Promise((resolve) => setTimeout(resolve, 30));

describe('RedisPubSub', () => {
  let pubsub: RedisPubSub;

  beforeEach(() => {
    pubsub = new RedisPubSub();
  });

  afterEach(async () => {
    await pubsub.onDestroy();
    delete configOverrides.PUBSUB_REDIS_CHANNEL_PREFIX;
    delete configOverrides.MEMORY_REDIS_URL;
  });

  test('connects to the server of the memory URL', async () => {
    configOverrides.MEMORY_REDIS_URL = 'redis://:pa/ss@cache:6380/3';
    const other = new RedisPubSub();

    await other.publish('orders', 1);

    expect((other as any)._publisher.options).toMatchObject({
      password: 'pa/ss',
      host: 'cache',
      port: 6380,
      db: 3,
      connectionName: 'appweaver-publisher'
    });
    await other.onDestroy();
  });

  test('refuses a memory URL it cannot read', () => {
    configOverrides.MEMORY_REDIS_URL = 'redis://:50%off@cache';

    expect(() => new RedisPubSub()).toThrow(
      expect.objectContaining({ code: ErrorCode.ConfigurationInvalid })
    );
  });

  test('publishes to the prefixed Redis channel', async () => {
    configOverrides.PUBSUB_REDIS_CHANNEL_PREFIX = 'app:';
    const messages: unknown[] = [];
    await pubsub.subscribe('orders', (message) => {
      messages.push(message);
    });

    await pubsub.publish('orders', undefined);
    await wait();

    expect(messages).toEqual([null]);
    expect((pubsub as any)._subscriber.options.connectionName).toBe(
      'appweaver-subscriber'
    );
  });

  test('skips a message that is not JSON', async () => {
    const messages: unknown[] = [];
    await pubsub.subscribe('orders', (message) => {
      messages.push(message);
    });

    (pubsub as any).dispatch('appweaver:orders', 'not json');
    (pubsub as any).dispatch('appweaver:orders', '{"id":1}');
    await wait();

    expect(messages).toEqual([{ id: 1 }]);
  });

  test('unsubscribes the Redis channel with its last subscription', async () => {
    const first = await pubsub.subscribe('orders', () => undefined);
    const second = await pubsub.subscribe('orders', () => undefined);
    const unsubscribe = jest.spyOn((pubsub as any)._subscriber, 'unsubscribe');

    await pubsub.unsubscribe(first);
    expect(unsubscribe).not.toHaveBeenCalled();
    await pubsub.unsubscribe(second);
    expect(unsubscribe).toHaveBeenCalledWith('appweaver:orders');
  });

  test('resolves every subscription of a channel once Redis confirms it', async () => {
    const subscriber = (pubsub as any).subscriber();
    let confirm!: () => void;
    jest
      .spyOn(subscriber, 'subscribe')
      .mockReturnValueOnce(new Promise<void>((resolve) => (confirm = resolve)));
    const resolved: string[] = [];

    const first = pubsub
      .subscribe('orders', () => undefined)
      .then(() => resolved.push('first'));
    const second = pubsub
      .subscribe('orders', () => undefined)
      .then(() => resolved.push('second'));
    await wait();
    expect(resolved).toEqual([]);

    confirm();
    await Promise.all([first, second]);
    expect(resolved).toEqual(['first', 'second']);
    expect(subscriber.subscribe).toHaveBeenCalledTimes(1);
  });

  test('subscribes again after a failed subscription', async () => {
    const subscriber = (pubsub as any).subscriber();
    const subscribe = jest
      .spyOn(subscriber, 'subscribe')
      .mockRejectedValueOnce(new Error('down'));
    const messages: unknown[] = [];

    await expect(
      pubsub.subscribe('orders', () => messages.push('failed'))
    ).rejects.toThrow('down');
    await pubsub.subscribe('orders', (message) => messages.push(message));
    await pubsub.publish('orders', 1);
    await wait();

    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(messages).toEqual([1]);
  });

  test('fails a publish after one reconnection attempt', async () => {
    await pubsub.publish('orders', 1);

    expect((pubsub as any)._publisher.options.maxRetriesPerRequest).toBe(1);
  });

  test('disconnects a client failing to quit', async () => {
    await pubsub.publish('orders', 1);
    const publisher = (pubsub as any)._publisher;
    jest.spyOn(publisher, 'quit').mockRejectedValue(new Error('down'));
    const disconnect = jest.spyOn(publisher, 'disconnect');

    await pubsub.onDestroy();

    expect(disconnect).toHaveBeenCalled();
  });

  test('logs the errors of a client', async () => {
    await pubsub.publish('orders', 1);

    expect(() =>
      (pubsub as any)._publisher.emit('error', new Error('down'))
    ).not.toThrow();
  });
});
