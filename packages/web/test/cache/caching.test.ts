import { AsyncResource } from 'node:async_hooks';
import Fastify, { FastifyInstance } from 'fastify';
import { fastifyRequestContext } from '@fastify/request-context';
import { AuthUser } from '@appweaver/common';
import {
  define,
  runInAuthContext,
  setAuthContext,
  CacheService
} from '@appweaver/core';
import {
  brotliDecompressSync,
  gunzipSync,
  gzipSync,
  inflateSync,
  zstdDecompressSync
} from 'node:zlib';
import caching from '../../cache/caching';
import { registerCompression } from '../../server/compression';
import { resetContext } from '@appweaver/testing';

const user: AuthUser = { id: 1, email: 'user@test.com', roles: [] };

describe('caching', () => {
  let app: FastifyInstance;
  let store: Map<string, any>;
  let cacheService: Record<string, jest.Mock>;
  let handler: jest.Mock;
  // The user of the next requests, when it changes between them
  let setUser: AuthUser | undefined;

  /** Mounts the caching plugin over a route answering with its call count. */
  async function server(
    config: Record<string, unknown>,
    method: 'GET' | 'POST' | 'PUT' = 'GET',
    status: number = 200,
    authUser: AuthUser | null = user
  ): Promise<void> {
    app = Fastify({ logger: false });
    app.register(fastifyRequestContext, {
      defaultStoreValues: { cached: undefined },
      createAsyncResource: () =>
        runInAuthContext(() => {
          setAuthContext({ authUser: setUser ?? authUser });
          return new AsyncResource('appweaver-request');
        })
    });
    app.register(caching);
    app.after(() => {
      app.route({
        method,
        url: '/posts',
        config,
        handler: async (_request, reply) =>
          reply.code(status).send({ calls: handler() })
      });
    });
    await app.ready();
  }

  const send = async (method: 'GET' | 'POST' | 'PUT' = 'GET') => {
    const response = await app.inject({ method, url: '/posts', payload: {} });
    return { status: response.statusCode, body: response.json() };
  };

  beforeEach(() => {
    resetContext();
    setUser = undefined;
    store = new Map();
    let calls = 0;
    handler = jest.fn(() => ++calls);
    cacheService = {
      buildCacheKey: jest.fn(({ method, url }) => `${method}:${url}`),
      getCachedValue: jest.fn(async (key: string) => store.get(key)),
      addToCache: jest.fn(async (key: string, value: any) => {
        store.set(key, value);
      })
    };
    define(cacheService, CacheService);
  });

  afterEach(async () => {
    await app?.close();
  });

  afterAll(() => {
    resetContext();
  });

  describe('compressed responses', () => {
    const big = 'x'.repeat(4096);

    /** Mounts the compression and the caching plugin over a route of a big payload. */
    async function compressingServer(
      config: Record<string, unknown> = { cache: true },
      headers: Record<string, string> = {}
    ): Promise<void> {
      app = Fastify({ logger: false });
      registerCompression(app);
      app.register(fastifyRequestContext, {
        defaultStoreValues: { cached: undefined },
        createAsyncResource: () =>
          runInAuthContext(() => {
            setAuthContext({ authUser: user });
            return new AsyncResource('appweaver-request');
          })
      });
      app.register(caching);
      app.after(() => {
        app.get('/posts', { config }, async (_request, reply) => {
          reply.headers(headers);
          return { calls: handler(), big };
        });
      });
      await app.ready();
    }

    const get = (encoding?: string) =>
      app.inject({
        url: '/posts',
        headers: encoding ? { 'accept-encoding': encoding } : {}
      });

    test('stores the payload compressed once, beside the uncompressed one', async () => {
      await compressingServer();

      const first = await get('gzip');
      const second = await get('gzip');

      expect(handler).toHaveBeenCalledTimes(1);
      for (const response of [first, second]) {
        expect(response.headers['content-encoding']).toBe('gzip');
        expect(response.headers.vary).toBe('accept-encoding');
        expect(JSON.parse(gunzipSync(response.rawPayload).toString())).toEqual({
          calls: 1,
          big
        });
      }
      const [stored] = [...store.values()];
      expect(JSON.parse(stored.payload)).toEqual({ calls: 1, big });
      expect(stored.headers['content-encoding']).toBeUndefined();
      expect(stored.encoding).toBe('gzip');
      expect(
        JSON.parse(gunzipSync(Buffer.from(stored.encoded, 'base64')).toString())
      ).toEqual({ calls: 1, big });
    });

    test('serves the uncompressed payload to a client without the encoding', async () => {
      await compressingServer();
      await get('gzip');

      const plain = await get();

      expect(plain.headers['content-encoding']).toBeUndefined();
      expect(plain.json()).toEqual({ calls: 1, big });
    });

    test('stores a variant for a client of another encoding, bound to the entry', async () => {
      await compressingServer();
      await get('gzip');

      const first = await get('zstd;q=1, gzip;q=0');
      const second = await get('zstd;q=1, gzip;q=0');

      expect(handler).toHaveBeenCalledTimes(1);
      for (const response of [first, second]) {
        expect(response.headers['content-encoding']).toBe('zstd');
        expect(
          JSON.parse(zstdDecompressSync(response.rawPayload).toString())
        ).toEqual({ calls: 1, big });
      }
      const [entryKey, variantKey] = [...store.keys()];
      expect(variantKey).toBe(`${entryKey}:zstd`);
      expect(store.get(variantKey).id).toBe(store.get(entryKey).id);
      expect(cacheService.addToCache).toHaveBeenLastCalledWith(
        variantKey,
        expect.anything(),
        expect.any(Number),
        true
      );
    });

    test('ends the key of a variant like the key of its entry', async () => {
      cacheService.buildCacheKey.mockImplementation(() => 'req:!Post!:inv');
      await compressingServer();
      await get();

      await get('gzip');

      expect([...store.keys()]).toEqual([
        'req:!Post!:inv',
        'req:!Post!:gzip:inv'
      ]);
    });

    test('ignores the variant of a previous entry', async () => {
      await compressingServer();
      await get();
      const [entryKey] = [...store.keys()];
      store.set(`${entryKey}:gzip`, {
        id: 'previous',
        encoded: gzipSync('stale').toString('base64')
      });

      const response = await get('gzip');

      expect(JSON.parse(gunzipSync(response.rawPayload).toString())).toEqual({
        calls: 1,
        big
      });
    });

    test('stores no variant of an expired entry', async () => {
      await compressingServer();
      await get();
      const [entryKey] = [...store.keys()];
      store.get(entryKey).expiresAt = Date.now() - 1;

      const response = await get('gzip');
      expect(response.headers['content-encoding']).toBe('gzip');
      expect(store.size).toBe(1);
    });

    test('negotiates the preferred encoding of the qualities', async () => {
      await compressingServer();

      const response = await get('gzip;q=0.5, zstd;q=0.9, x-gzip');

      expect(response.headers['content-encoding']).toBe('gzip');
      expect([...store.values()][0].encoding).toBe('gzip');
    });

    test('accepts an encoding through the wildcard', async () => {
      await compressingServer();
      await get('*');

      const response = await get('*;q=0.1');

      expect(response.headers['content-encoding']).toBe('zstd');
      expect(zstdDecompressSync(response.rawPayload).toString()).toContain(big);
    });

    test.each([
      ['a route without compression', { cache: true, compress: false }, {}],
      [
        'a payload under the threshold of the route',
        { cache: true, compress: { threshold: '1MB' } },
        {}
      ],
      [
        'a response forbidding a transformation',
        { cache: true },
        { 'cache-control': 'no-transform' }
      ],
      [
        'a binary response',
        { cache: true },
        { 'content-type': 'application/octet-stream' }
      ]
    ])(
      'stores no compressed payload for %s',
      async (_name, config, headers) => {
        await compressingServer(config, headers);

        await get('gzip');

        expect([...store.values()][0].encoded).toBeUndefined();
      }
    );

    test('stores no compressed payload without an accepted encoding', async () => {
      await compressingServer();

      await get('identity, *;q=0');
      await app.inject({
        url: '/posts',
        headers: { 'accept-encoding': 'gzip', 'x-no-compression': '1' }
      });

      expect([...store.values()][0].encoded).toBeUndefined();
    });

    test('keeps the other values of the Vary header', async () => {
      await compressingServer({ cache: true }, { vary: 'origin' });

      const first = await get('gzip');
      const second = await get('gzip');

      expect(first.headers.vary).toBe('origin, accept-encoding');
      expect(second.headers['content-encoding']).toBe('gzip');
    });

    test('uses the levels of the route', async () => {
      await compressingServer({
        cache: true,
        compress: { encodings: ['br'], levels: { br: 11 } }
      });

      await get('br');
      const response = await get('br');

      expect(response.headers['content-encoding']).toBe('br');
      expect(brotliDecompressSync(response.rawPayload).toString()).toContain(
        big
      );
    });

    test('compresses with deflate', async () => {
      await compressingServer({
        cache: true,
        compress: { encodings: ['deflate'] }
      });

      await get('deflate');
      const response = await get('deflate');

      expect(inflateSync(response.rawPayload).toString()).toContain(big);
    });
  });

  test('serves a repeated request from the cache', async () => {
    await server({ cache: { ttl: 5000 } });

    const first = await send();
    const second = await send();

    expect(first).toEqual({ status: 200, body: { calls: 1 } });
    expect(second).toEqual(first);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(cacheService.addToCache).toHaveBeenCalledTimes(1);
    expect(cacheService.addToCache).toHaveBeenCalledWith(
      'GET:/posts',
      expect.objectContaining({ statusCode: 200 }),
      5000
    );
  });

  test.each([
    ['no cache option', {}, 'GET'],
    ['caching disabled', { cache: false }, 'GET'],
    ['a zero TTL', { cache: { ttl: 0, key: 'posts' } }, 'GET'],
    ['a write method', { cache: true }, 'PUT']
  ] as const)('skips a route with %s', async (_name, config, method) => {
    await server(config, method);

    await send(method);
    await send(method);

    expect(handler).toHaveBeenCalledTimes(2);
    expect(cacheService.getCachedValue).not.toHaveBeenCalled();
  });

  test('does not cache an unsuccessful response', async () => {
    await server({ cache: true }, 'POST', 404);

    await send('POST');
    await send('POST');

    expect(handler).toHaveBeenCalledTimes(2);
    expect(cacheService.addToCache).not.toHaveBeenCalled();
  });

  test('keys the custom key of the route config by its scope and models', async () => {
    const cacheKey = jest.fn(() => 'posts:custom');
    await server({ cache: { key: cacheKey, modelName: 'Post' } });

    await send();

    expect(cacheKey).toHaveBeenCalledWith(expect.anything(), user);
    expect(cacheService.buildCacheKey).toHaveBeenCalledWith({
      baseKey: 'req',
      url: 'posts:custom',
      modelName: 'Post',
      relations: undefined,
      skipInvalidation: undefined,
      authUser: user
    });
  });

  test('keys a custom string key by the shared scope', async () => {
    await server({ cache: { key: 'report', scope: 'shared' } });

    await send();

    expect(cacheService.buildCacheKey).toHaveBeenCalledWith(
      expect.objectContaining({
        baseKey: 'req:shared',
        url: 'report',
        authUser: undefined
      })
    );
  });

  test('builds the key without the user of an unauthenticated request', async () => {
    await server({ cache: true }, 'GET', 200, null);

    const response = await send();

    expect(response.status).toBe(200);
    expect(cacheService.buildCacheKey).toHaveBeenCalledWith(
      expect.objectContaining({ authUser: undefined })
    );
  });

  test.each([undefined, 'public'])(
    'keeps the anonymous response of a public route apart from the ones of its users (scope %s)',
    async (scope) => {
      const config = { cache: { modelName: 'Post', scope }, public: true };
      await server(config, 'GET', 200, null);
      await send();
      expect(cacheService.buildCacheKey).toHaveBeenLastCalledWith(
        expect.objectContaining({
          baseKey: 'req',
          modelName: 'Post',
          authUser: undefined
        })
      );

      setUser = user;
      await send();
      expect(cacheService.buildCacheKey).toHaveBeenLastCalledWith(
        expect.objectContaining({ authUser: user })
      );
    }
  );

  test('builds the key of the user scope with the user', async () => {
    await server({ cache: { scope: 'user' } });

    await send();

    expect(cacheService.buildCacheKey).toHaveBeenCalledWith(
      expect.objectContaining({ baseKey: 'req', authUser: user })
    );
  });

  test('builds one key of the shared scope for every user', async () => {
    await server({ cache: { scope: 'shared', ttl: 1000 } });

    const first = await send();
    setUser = { ...user, id: 2 };
    const second = await send();

    expect(second).toEqual(first);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(cacheService.buildCacheKey).toHaveBeenCalledWith(
      expect.objectContaining({ baseKey: 'req:shared', authUser: undefined })
    );
  });

  test('refuses the public scope on an authenticated route', async () => {
    app = Fastify({ logger: false });
    app.register(caching);
    app.register(async (scope) => {
      scope.get(
        '/posts',
        { config: { cache: { scope: 'public' } } },
        async () => ({})
      );
    });

    await expect(app.ready()).rejects.toMatchObject({
      code: 'CONFIGURATION_INVALID'
    });
  });

  test('replays only the headers describing the payload', async () => {
    app = Fastify({ logger: false });
    app.register(fastifyRequestContext, {
      defaultStoreValues: { cached: undefined }
    });
    app.register(caching);
    app.get(
      '/posts',
      { config: { cache: true, public: true } },
      async (request, reply) =>
        reply
          .header('access-control-allow-origin', request.headers.origin)
          .header('x-request-id', String(request.id))
          .header('etag', '"v1"')
          .header('cache-control', 'private, max-age=60')
          .header('vary', 'authorization')
          .send({ calls: handler() })
    );
    await app.ready();

    await app.inject({
      url: '/posts',
      headers: { origin: 'https://a.example' }
    });
    const cached = await app.inject({
      url: '/posts',
      headers: { origin: 'https://b.example' }
    });

    expect(cached.json()).toEqual({ calls: 1 });
    expect(cached.headers['etag']).toBe('"v1"');
    expect(cached.headers['cache-control']).toBe('private, max-age=60');
    expect(cached.headers['vary']).toBe('authorization');
    expect(cached.headers['content-type']).toMatch(/application\/json/);
    expect(cached.headers['access-control-allow-origin']).toBeUndefined();
    expect(cached.headers['x-request-id']).toBeUndefined();
    expect(Object.keys(store.values().next().value.headers).sort()).toEqual([
      'cache-control',
      'content-type',
      'etag',
      'vary'
    ]);
  });

  test('builds the key of a request once', async () => {
    await server({ cache: { ttl: 5000 } });

    await send();

    expect(cacheService.buildCacheKey).toHaveBeenCalledTimes(1);
  });
});
