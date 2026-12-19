import {
  AuthUser,
  Cache,
  configOverrides,
  makeHash,
  RelationConfig,
  ResourceModel
} from '@appweaver/common';
import { recordTelemetry, TelemetryRecorder } from '@appweaver/testing';
import { Cache as CoreCache } from '../../cache/cache';
import { CacheService } from '../../cache/cache-service';
import { context } from '../../context/context';
import { runAs } from '../../context/auth-context';
import { define } from '../../context/dependency-injection';
import { InMemory } from '../../memory/in-memory';
import { resetContext } from '../fixtures/context-fixture';
import {
  TransactionContext,
  runInTransaction,
  settleTransaction
} from '../../context/transaction-scope';

const transactionContext = (): TransactionContext => ({
  tx: {},
  commitCallbacks: new Map(),
  rollbackCallbacks: []
});

/** Registers a model with its relations, all the cache service reads of it. */
const createModel = (model: { name: string; relations?: RelationConfig }) =>
  context.resource.models.set(model.name, {
    name: model.name,
    config: { relations: model.relations }
  } as unknown as ResourceModel);

class TestCache extends CoreCache {
  constructor() {
    super(new InMemory());
  }
}

describe('cache-service', () => {
  let cache: TestCache;
  let service: CacheService;

  beforeEach(() => {
    resetContext();
    cache = new TestCache();
    define(cache, Cache);
    service = new CacheService();
  });

  afterAll(() => {
    resetContext();
  });

  describe('cache', () => {
    test('exposes the injected cache instance', () => {
      expect(service.cache).toBe(cache);
    });
  });

  describe('addToCache / getCachedValue', () => {
    test('reads a cached value with a single lookup', async () => {
      await service.addToCache('posts:1', { id: 1 });
      const hasSpy = jest.spyOn(cache, 'has');

      await expect(service.getCachedValue('posts:1')).resolves.toEqual({
        id: 1
      });
      expect(hasSpy).not.toHaveBeenCalled();
    });

    test('adds a value and reads it back', async () => {
      await expect(service.addToCache('posts:1', { id: 1 })).resolves.toBe(
        true
      );

      await expect(service.getCachedValue('posts:1')).resolves.toEqual({
        id: 1
      });
    });

    test('returns null for a value that is not cached', async () => {
      await expect(service.getCachedValue('missing')).resolves.toBeNull();
    });

    test('does not overwrite an existing entry by default', async () => {
      await service.addToCache('posts:1', { id: 1 });

      await expect(service.addToCache('posts:1', { id: 2 })).resolves.toBe(
        false
      );
      await expect(service.getCachedValue('posts:1')).resolves.toEqual({
        id: 1
      });
    });

    test('replaces an existing entry when requested', async () => {
      await service.addToCache('posts:1', { id: 1 });

      await expect(
        service.addToCache('posts:1', { id: 2 }, undefined, true)
      ).resolves.toBe(true);
      await expect(service.getCachedValue('posts:1')).resolves.toEqual({
        id: 2
      });
    });

    test('honours the given ttl', async () => {
      await service.addToCache('posts:1', { id: 1 }, 20);

      await new Promise((resolve) => setTimeout(resolve, 40));

      await expect(service.getCachedValue('posts:1')).resolves.toBeNull();
    });
  });

  describe('removeCachedValue', () => {
    test('removes a cached value', async () => {
      await service.addToCache('posts:1', { id: 1 });

      await expect(service.removeCachedValue('posts:1')).resolves.toBe(true);
      await expect(service.getCachedValue('posts:1')).resolves.toBeNull();
    });

    test('returns false for a value that is not cached', async () => {
      await expect(service.removeCachedValue('missing')).resolves.toBe(false);
    });
  });

  describe('invalidateCache', () => {
    test('expires the entries related to the model', async () => {
      await service.addToCache('posts:query:!Post!:inv', { id: 1 });
      await service.addToCache('users:query:!User!:inv', { id: 1 });

      await service.invalidateCache('Post', 'create');

      await expect(
        service.getCachedValue('posts:query:!Post!:inv')
      ).resolves.toBeNull();
      await expect(
        service.getCachedValue('users:query:!User!:inv')
      ).resolves.toEqual({ id: 1 });
    });

    test('expires the entries once the transaction commits', async () => {
      const context = transactionContext();
      await service.addToCache('posts:query:!Post!:inv', { id: 1 });

      await runInTransaction(context, () =>
        service.invalidateCache('Post', 'create')
      );
      await expect(
        service.getCachedValue('posts:query:!Post!:inv')
      ).resolves.toEqual({ id: 1 });

      await settleTransaction(context, true);
      await expect(
        service.getCachedValue('posts:query:!Post!:inv')
      ).resolves.toBeNull();
    });

    test('keeps the entries when the transaction rolls back', async () => {
      const context = transactionContext();
      await service.addToCache('posts:query:!Post!:inv', { id: 1 });

      await runInTransaction(context, () =>
        service.invalidateCache('Post', 'create')
      );
      await settleTransaction(context, false);

      await expect(
        service.getCachedValue('posts:query:!Post!:inv')
      ).resolves.toEqual({ id: 1 });
    });

    test('keeps entries that opted out of invalidation', async () => {
      await service.addToCache('posts:static:!Post!', { id: 1 });

      await service.invalidateCache('Post', 'update');

      await expect(
        service.getCachedValue('posts:static:!Post!')
      ).resolves.toEqual({ id: 1 });
    });
  });

  describe('buildCacheKey', () => {
    test('joins the given key parts', () => {
      const key = service.buildCacheKey({
        baseKey: 'route',
        method: 'GET',
        url: '/api/posts'
      });

      expect(key).toBe('route:GET:/api/posts:inv');
    });

    test('omits the invalidation suffix when invalidation is skipped', () => {
      const key = service.buildCacheKey({
        baseKey: 'route',
        method: 'GET',
        url: '/api/posts',
        skipInvalidation: true
      });

      expect(key).toBe('route:GET:/api/posts');
    });

    test('adds the user id for a user specific key', () => {
      const key = service.buildCacheKey({
        baseKey: 'route',
        method: 'GET',
        url: '/api/posts',
        authUser: { id: 42 } as AuthUser
      });

      expect(key).toBe('route:42:GET:/api/posts:inv');
    });

    test('keys a user authenticated with an API key by the key too', () => {
      const user = { id: 42 } as AuthUser;
      const build = () =>
        service.buildCacheKey({ baseKey: 'route', url: '/a', authUser: user });

      const scoped = runAs(user, build, { apiKey: { id: 7 } });
      const other = runAs({ id: 43 } as AuthUser, build, {
        apiKey: { id: 7 }
      });

      expect(scoped).toBe('route:42~key7:/a:inv');
      expect(other).toBe('route:42:/a:inv');
      expect(runAs(user, build)).toBe('route:42:/a:inv');
    });

    test('keys a user by the tenant the call acts in and by the access to every tenant', () => {
      const user = { id: 42, tenantId: 3 } as AuthUser;
      const build = () =>
        service.buildCacheKey({ baseKey: 'route', url: '/a', authUser: user });

      expect(runAs(user, build, { tenantId: 5 })).toBe(
        'route:42~tenant5:/a:inv'
      );
      expect(runAs(user, build, { tenantId: 3 })).toBe('route:42:/a:inv');
      expect(runAs(user, build, { allTenantsAccess: true })).toBe(
        'route:42~tenants:/a:inv'
      );
      expect(
        runAs(user, build, { apiKey: { id: 7 }, allTenantsAccess: true })
      ).toBe('route:42~key7~tenants:/a:inv');
    });

    test('hashes the request body', () => {
      const body = { filter: { enabled: true } };

      const key = service.buildCacheKey({
        baseKey: 'route',
        method: 'POST',
        url: '/api/posts/query',
        body
      });

      expect(key).toBe(
        `route:POST:/api/posts/query:${makeHash(JSON.stringify(body))}:inv`
      );
    });

    test('produces different keys for different bodies', () => {
      const first = service.buildCacheKey({
        baseKey: 'route',
        body: { page: 1 }
      });
      const second = service.buildCacheKey({
        baseKey: 'route',
        body: { page: 2 }
      });

      expect(first).not.toBe(second);
    });

    test('adds the explicitly listed relations', () => {
      const key = service.buildCacheKey({
        baseKey: 'route',
        url: '/api/posts',
        relations: ['Post', 'User']
      });

      expect(key).toContain('!Post!User!');
    });

    test('uses a single explicit relation', () => {
      const key = service.buildCacheKey({
        baseKey: 'route',
        url: '/api/posts',
        relations: ['Post']
      });

      expect(key).toContain('!Post!');
    });

    test('collects the model relations for a model based key', () => {
      createModel({ name: 'User' });
      createModel({
        name: 'Post',
        relations: { author: { model: 'User', type: 'oneToMany', owner: true } }
      });

      const key = service.buildCacheKey({
        baseKey: 'route',
        url: '/api/posts',
        modelName: 'Post'
      });

      expect(key).toContain('!Post!User!');
    });

    test('skips relations excluded from the output', () => {
      createModel({ name: 'User' });
      createModel({
        name: 'Post',
        relations: {
          author: {
            model: 'User',
            type: 'oneToMany',
            owner: true,
            output: { type: 'none' }
          }
        }
      });

      const key = service.buildCacheKey({
        baseKey: 'route',
        url: '/api/posts',
        modelName: 'Post'
      });

      expect(key).toContain('!Post!');
      expect(key).not.toContain('User');
    });

    test('collects the relations of the nested includes from their related models', () => {
      createModel({ name: 'Tag' });
      createModel({ name: 'User' });
      createModel({
        name: 'Comment',
        relations: {
          tags: { model: 'Tag', type: 'manyToMany' },
          author: { model: 'User', type: 'manyToOne', owner: true }
        }
      });
      createModel({
        name: 'Post',
        relations: {
          comments: {
            model: 'Comment',
            type: 'oneToMany',
            output: {
              type: 'always',
              include: {
                tags: { type: 'always' },
                author: { type: 'none' },
                missing: { type: 'always' }
              }
            }
          }
        }
      });

      const key = service.buildCacheKey({
        baseKey: 'route',
        url: '/api/posts',
        modelName: 'Post'
      });

      expect(key).toContain('!Post!Comment!Tag!');
      expect(key).not.toContain('User');
    });

    test('follows the includes nested in an include', () => {
      createModel({ name: 'Country' });
      createModel({
        name: 'User',
        relations: { country: { model: 'Country', type: 'manyToOne' } }
      });
      createModel({
        name: 'Comment',
        relations: { author: { model: 'User', type: 'manyToOne' } }
      });
      createModel({
        name: 'Post',
        relations: {
          comments: {
            model: 'Comment',
            type: 'oneToMany',
            output: {
              type: 'always',
              include: {
                author: {
                  type: 'always',
                  include: { country: { type: 'always' } }
                }
              }
            }
          }
        }
      });

      expect(
        service.buildCacheKey({ baseKey: 'route', modelName: 'Post' })
      ).toContain('!Post!Comment!User!Country!');
    });

    test('collects the models no relation points at for the wildcard', () => {
      createModel({ name: 'User' });
      createModel({
        name: 'Post',
        relations: { author: { model: 'User', type: 'oneToMany', owner: true } }
      });

      const key = service.buildCacheKey({
        baseKey: 'route',
        url: '/api/posts',
        relations: ['*']
      });

      expect(key).toContain('!User!Post!');
    });

    test('collects the relations of every model for the wildcard', () => {
      createModel({ name: 'User' });
      createModel({
        name: 'Post',
        relations: { author: { model: 'User', type: 'oneToMany', owner: true } }
      });

      const key = service.buildCacheKey({
        baseKey: 'route',
        url: '/api/posts',
        relations: ['*']
      });

      expect(key).toContain('!User!');
    });

    test('deduplicates the collected relations', () => {
      const key = service.buildCacheKey({
        baseKey: 'route',
        url: '/api/posts',
        relations: ['Post', 'Post', 'User']
      });

      expect(key).toContain('!Post!User!');
    });

    test('skips empty key parts', () => {
      expect(service.buildCacheKey({ baseKey: 'route' })).toBe('route:inv');
    });
  });

  describe('telemetry', () => {
    let telemetry: TelemetryRecorder;

    beforeEach(() => {
      telemetry = recordTelemetry();
    });

    afterEach(async () => {
      await telemetry.stop();
      delete configOverrides.TELEMETRY_INSTRUMENTATIONS_CACHE;
    });

    test('counts the hits and the misses of the lookups', async () => {
      await service.addToCache('posts:1', { id: 1 });
      await service.getCachedValue('posts:1');
      await service.getCachedValue('posts:1');
      await service.getCachedValue('posts:2');

      const metric = await telemetry.metric('appweaver.cache.requests');
      expect(
        metric?.dataPoints.map((point) => [
          point.attributes['appweaver.cache.result'],
          point.value
        ])
      ).toEqual([
        ['hit', 2],
        ['miss', 1]
      ]);
    });

    test('counts nothing with the instrumentation off', async () => {
      configOverrides.TELEMETRY_INSTRUMENTATIONS_CACHE = false;

      await service.getCachedValue('posts:1');

      expect(
        await telemetry.metric('appweaver.cache.requests')
      ).toBeUndefined();
    });
  });
});
