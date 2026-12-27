import {
  Cache,
  configOverrides,
  Events,
  Memory,
  Storage
} from '@appweaver/common';
import { CacheService, define } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import {
  FilesystemStorage,
  InMemory,
  MemoryCache,
  NodeEvents
} from '@appweaver/core/drivers';
import { resetContext } from '@appweaver/testing';
import { createServer } from '../../server/create-server';
import { registerRoute } from '../../server/register-route';
import { Server } from '../../types/server';

describe('create-server', () => {
  // The schemas the routes of the framework defined when they were imported
  const imported = [...context.definitions];
  let server: Server | undefined;
  let calls: number;

  beforeEach(() => {
    resetContext();
    context.definitions.push(...imported);
    calls = 0;
    configOverrides.HEALTH_CHECK_ENABLED = false;
    configOverrides.SWAGGER_ENABLED = false;
    define(new NodeEvents(), Events);
    define(new FilesystemStorage(), Storage);
    define(new InMemory(), Memory);
    registerRoute(
      (router) => {
        router.get('/counter', async () => ({ calls: ++calls }));
      },
      { apiPrefix: false, public: true, cache: { ttl: 60_000 } }
    );
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  afterAll(() => {
    resetContext();
  });

  /** The bodies of two requests to the cached route. */
  const requestTwice = async () => {
    server = createServer();
    const first = await server.inject('/counter');
    const second = await server.inject('/counter');
    return [first.json(), second.json()];
  };

  describe('createServer', () => {
    test('answers a cached route from the cache', async () => {
      define(new MemoryCache(), Cache);
      define(new CacheService(), CacheService);

      expect(await requestTwice()).toEqual([{ calls: 1 }, { calls: 1 }]);
    });

    test('calls a cached route every time without a cache provider', async () => {
      expect(await requestTwice()).toEqual([{ calls: 1 }, { calls: 2 }]);
    });
  });
});
