import {
  CONFIG,
  Database,
  ErrorCode,
  Events,
  RESOURCE_NAME,
  RESOURCE_POLICY_TYPE,
  RESOURCE_SERVICE_TYPE,
  RESOURCE_TYPE,
  ResourceId
} from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { define, CacheService, runAsSystem } from '@appweaver/core';
import { NodeEvents } from '@appweaver/core/drivers';
import { createModel } from '../../factory/create-model';
import { createService } from '../../factory/create-service';
import { FullTextService } from '../../search/full-text-service';
import { withoutPolicies } from '../../utils/policy-util';
import { resetContext, runTestsAsAnonymous } from '@appweaver/testing';
import { linkModels } from '@appweaver/testing';
import { createDatabaseStub, DatabaseStub } from '@appweaver/testing';

// The policies apply to the calls of a request, not to the application's own calls
runTestsAsAnonymous();

const policy = (config: Record<string, any>) =>
  ({
    modelName: 'Post',
    ...config,
    [RESOURCE_TYPE]: RESOURCE_POLICY_TYPE
  }) as any;

describe('create-service', () => {
  let db: DatabaseStub;

  beforeEach(() => {
    resetContext();

    db = createDatabaseStub(['Post']);
    define(db.database, Database as any);
    define(new NodeEvents(), Events as any);
    define(
      { invalidateCache: jest.fn().mockResolvedValue(undefined) } as any,
      CacheService
    );

    createModel({ name: 'Post', scalars: { title: { type: 'string' } } });
    linkModels();
    define(policy({}), 'Post');

    db.setResult('Post', 'findFirst', { id: 1, title: 'First' });
    db.setResult('Post', 'findMany', [{ id: 1, title: 'First' }]);
    db.setResult('Post', 'count', 1);
    db.setResult('Post', 'create', { id: 1, title: 'First' });
    db.setResult('Post', 'update', { id: 1, title: 'Updated' });
    db.setResult('Post', 'delete', { id: 1, title: 'First' });
  });

  afterAll(() => {
    resetContext();
  });

  describe('createService', () => {
    test('creates a service class registered in the context', () => {
      const Service = createService({ modelName: 'Post' });

      expect(Service.name).toBe('PostService');
      expect(Service[RESOURCE_TYPE]).toBe(RESOURCE_SERVICE_TYPE);
      expect(Service[RESOURCE_NAME]).toBe('Post');
      expect(context.resource.services.get('Post')).toBe(Service);
    });

    test('keeps the service configuration on the class and the instance', () => {
      const config = { modelName: 'Post' };
      const Service = createService(config);

      expect(Service[CONFIG]).toBe(config);
      expect(new Service()[CONFIG]).toBe(config);
    });

    test('capitalizes the model name', () => {
      const Service = createService({ modelName: 'post' });

      expect(Service[RESOURCE_NAME]).toBe('Post');
    });

    test('fails when the same model is registered twice', () => {
      const first = createService({ modelName: 'Post' });

      expect(() => createService({ modelName: 'Post' })).toThrow(
        expect.objectContaining({
          code: 'CONTEXT_DEFINITION_DUPLICATE',
          message: expect.stringContaining("extendService('Post', ...)")
        })
      );
      expect(context.resource.services.get('Post')).toBe(first);
    });

    test('replaces the service when the override flag is set', () => {
      createService({ modelName: 'Post' });
      const second = createService({ modelName: 'Post' }, { override: true });

      expect(context.resource.services.get('Post')).toBe(second);
    });
  });

  describe('lifecycle hooks', () => {
    test('calls the find hooks around the action', async () => {
      const calls: string[] = [];
      const Service = createService({
        modelName: 'Post',
        beforeFind: (id: ResourceId) => {
          calls.push(`before:${id}`);
        },
        afterFind: (result: any) => {
          calls.push(`after:${result.id}`);
        }
      });

      await new Service().find(1);

      expect(calls).toEqual(['before:1', 'after:1']);
    });

    test('calls the query hooks with the query options', async () => {
      const beforeQuery = jest.fn();
      const afterQuery = jest.fn();
      const Service = createService({
        modelName: 'Post',
        beforeQuery,
        afterQuery
      });

      await new Service().query({
        filter: { title: 'First' },
        page: 2,
        size: 10,
        sort: 'title',
        totalCount: true
      });

      expect(beforeQuery).toHaveBeenCalledWith({
        filter: { title: 'First' },
        page: 2,
        size: 10,
        sort: 'title',
        totalCount: true
      });
      expect(afterQuery).toHaveBeenCalledWith(
        expect.objectContaining({ totalCount: 1 })
      );
    });

    test('forwards the cursor and the count flag to the query', async () => {
      const beforeQuery = jest.fn();
      const Service = createService({ modelName: 'Post', beforeQuery });
      const service = new Service();
      db.setResult('Post', 'findMany', [{ id: 1 }, { id: 2 }, { id: 3 }]);

      const first = await service.query({ page: 1, size: 2 });
      const result = await service.query({
        page: 1,
        size: 2,
        sort: '-createdAt',
        cursor: first.nextCursor,
        totalCount: false
      });

      expect(beforeQuery).toHaveBeenLastCalledWith({
        page: 1,
        size: 2,
        sort: '-createdAt',
        cursor: first.nextCursor,
        totalCount: false
      });
      expect(result.totalCount).toBeNull();
    });

    test('calls the create hooks', async () => {
      const beforeCreate = jest.fn();
      const afterCreate = jest.fn();
      const Service = createService({
        modelName: 'Post',
        beforeCreate,
        afterCreate
      });

      await new Service().create({ title: 'First' } as any);

      expect(beforeCreate).toHaveBeenCalledWith({ title: 'First' });
      expect(afterCreate).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 }),
        { title: 'First' }
      );
    });

    test('runs the hooks before a write once the policy allows it, on the restricted data', async () => {
      const hooks = {
        beforeCreate: jest.fn((data: any) => {
          data.title = 'Hooked';
        }),
        beforeUpdate: jest.fn(),
        beforeDelete: jest.fn()
      };
      const checkAccess = jest.fn((): boolean => false);
      define(
        policy({
          writeRestrictions: () => ({ title: 'Restricted' }),
          checkAccess
        }),
        'Post',
        'override'
      );
      const Service = createService({ modelName: 'Post', ...hooks });
      const service = new Service();
      const denied = { code: 'RESOURCE_FORBIDDEN' };

      await expect(service.create({ title: 'a' } as any)).rejects.toMatchObject(
        denied
      );
      await expect(
        service.update(1, { title: 'a' } as any)
      ).rejects.toMatchObject(denied);
      await expect(service.delete(1)).rejects.toMatchObject(denied);
      expect(hooks.beforeCreate).not.toHaveBeenCalled();
      expect(hooks.beforeUpdate).not.toHaveBeenCalled();
      expect(hooks.beforeDelete).not.toHaveBeenCalled();

      checkAccess.mockReturnValue(true);
      await service.update(1, { title: 'a' } as any);
      expect(hooks.beforeUpdate).toHaveBeenCalledWith(1, {
        title: 'Restricted'
      });
      await service.create({ title: 'a' } as any);
      expect(hooks.beforeCreate).toHaveBeenCalledTimes(1);
      // What the hook writes over a restriction is restricted again
      expect(db.lastQuery('create').args.data.title).toBe('Restricted');
    });

    test('calls the update hooks', async () => {
      const beforeUpdate = jest.fn();
      const afterUpdate = jest.fn();
      const Service = createService({
        modelName: 'Post',
        beforeUpdate,
        afterUpdate
      });

      await new Service().update(1, { title: 'Updated' } as any);

      expect(beforeUpdate).toHaveBeenCalledWith(1, { title: 'Updated' });
      expect(afterUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Updated' }),
        expect.objectContaining({ title: 'First' })
      );
    });

    test('calls the update hooks around a replacement with the reset fields', async () => {
      createModel(
        {
          name: 'Post',
          scalars: {
            title: { type: 'string' },
            summary: { type: 'string', required: false }
          }
        },
        { override: true }
      );
      linkModels();
      const beforeUpdate = jest.fn();
      const afterUpdate = jest.fn();
      const Service = createService({
        modelName: 'Post',
        beforeUpdate,
        afterUpdate
      });

      await new Service().replace(1, { title: 'Updated' } as any);

      expect(beforeUpdate).toHaveBeenCalledWith(1, {
        title: 'Updated',
        summary: null
      });
      expect(afterUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Updated' }),
        expect.objectContaining({ title: 'First' })
      );
    });

    test('lets the update hook change the data of a replacement', async () => {
      const Service = createService({
        modelName: 'Post',
        beforeUpdate: (_id, data: any) => {
          data.title = 'Hooked';
        }
      });

      await new Service().replace(1, { title: 'Updated' } as any);

      expect(db.lastQuery('update').args.data).toMatchObject({
        title: 'Hooked'
      });
    });

    test('calls the hooks of every item of a bulk operation', async () => {
      const beforeCreate = jest.fn();
      const afterUpdate = jest.fn();
      const beforeDelete = jest.fn();
      const Service = createService({
        modelName: 'Post',
        beforeCreate,
        afterUpdate,
        beforeDelete
      });
      const service = new Service();

      await service.bulkCreate([{ title: 'One' }, { title: 'Two' }] as any);
      await service.bulkUpdate([
        { id: 1, data: { title: 'One' } },
        { id: 1, data: { title: 'Two' } }
      ] as any);
      await service.bulkReplace([{ id: 1, data: { title: 'Three' } }] as any);
      await service.bulkDelete([1]);

      expect(beforeCreate.mock.calls).toEqual([
        [{ title: 'One' }],
        [{ title: 'Two' }]
      ]);
      expect(afterUpdate).toHaveBeenCalledTimes(3);
      expect(beforeDelete).toHaveBeenCalledWith(1);
    });

    test('lets the query hook change the query options', async () => {
      const Service = createService({
        modelName: 'Post',
        beforeQuery: (options) => {
          options.size = 5;
        }
      });

      await new Service().query({ size: 10 });

      // One record past the page is fetched to detect a further page
      expect(db.lastQuery('findMany').args.take).toBe(6);
    });

    test('calls the delete hooks', async () => {
      const beforeDelete = jest.fn();
      const afterDelete = jest.fn();
      const Service = createService({
        modelName: 'Post',
        beforeDelete,
        afterDelete
      });

      await new Service().delete(1);

      expect(beforeDelete).toHaveBeenCalledWith(1);
      expect(afterDelete).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 })
      );
    });

    test('propagates an error thrown by a before hook', async () => {
      const Service = createService({
        modelName: 'Post',
        beforeFind: () => {
          throw new Error('hook failure');
        }
      });

      await expect(new Service().find(1)).rejects.toThrow('hook failure');
      expect(db.queries).toHaveLength(0);
    });

    test('works without any configured hooks', async () => {
      const Service = createService({ modelName: 'Post' });

      await expect(new Service().find(1)).resolves.toMatchObject({ id: 1 });
    });
  });

  describe('text search', () => {
    test('uses a configured text search object', async () => {
      const Service = createService({
        modelName: 'Post',
        textSearch: { title: { contains: '{input}' } }
      });

      await new Service().query({ filter: { searchText: 'news' } });

      expect(db.lastQuery('findMany').args.where.AND).toContainEqual({
        title: { contains: 'news' }
      });
    });

    test('turns an OR object of a text search object into a list', async () => {
      const Service = createService({
        modelName: 'Post',
        textSearch: {
          OR: {
            title: { contains: '{input}' },
            excerpt: { contains: '{input}' }
          }
        }
      });

      await new Service().query({ filter: { searchText: 'news' } });

      expect(db.lastQuery('findMany').args.where.AND).toContainEqual({
        OR: [{ title: { contains: 'news' } }, { excerpt: { contains: 'news' } }]
      });
    });

    test('binds a cursor to the text search rather than to the filter', async () => {
      // The search term is stripped off the filter before the query is built,
      // so a cursor bound to the filter alone would carry over between searches
      const Service = createService({
        modelName: 'Post',
        textSearch: (input: string) => ({ title: { contains: input } })
      });
      const service = new Service();
      db.setResult('Post', 'findMany', [{ id: 1 }, { id: 2 }, { id: 3 }]);

      const first = await service.query({
        filter: { searchText: 'news' },
        page: 1,
        size: 2
      });

      await expect(
        service.query({
          filter: { searchText: 'other' },
          page: 1,
          size: 2,
          cursor: first.nextCursor
        })
      ).rejects.toMatchObject({ code: ErrorCode.ResourceInvalidCursor });
    });

    test('uses a configured text search function', async () => {
      const Service = createService({
        modelName: 'Post',
        textSearch: (input: string) => ({ title: { contains: input } })
      });

      await new Service().query({ filter: { searchText: 'news' } });

      expect(db.lastQuery('findMany').args.where.AND).toContainEqual({
        title: { contains: 'news' }
      });
    });

    test('matches the ids of the full-text search of a full-text mode', async () => {
      const filter = jest.fn(async () => ({ id: { in: [3, 1] } }));
      define({ filter }, FullTextService);
      const Service = createService({
        modelName: 'Post',
        textSearch: { mode: 'fts', fields: ['title'] }
      });

      await new Service().query({ filter: { searchText: 'news' } });

      expect(filter).toHaveBeenCalledWith('Post', 'news');
      expect(db.lastQuery('findMany').args.where.AND).toContainEqual({
        id: { in: [3, 1] }
      });
    });

    test('adds no text search filter by default', async () => {
      const Service = createService({ modelName: 'Post' });

      await new Service().query({ filter: { searchText: 'news' } });

      expect(db.lastQuery('findMany').args.where.AND).toEqual([{}, {}, {}]);
    });
  });

  describe('policy integration', () => {
    describe('checkEventAccess', () => {
      const event = {
        action: 'update' as const,
        current: { id: 1, title: 'First', authorId: 7 },
        previous: { id: 1, title: 'Old', authorId: 7 }
      };

      test('applies the events hook of the policy', async () => {
        const events = jest.fn().mockReturnValue(false);
        define(policy({ events }), 'Post', 'override');
        const Service = createService({ modelName: 'Post' });

        await expect(new Service().checkEventAccess(event)).resolves.toBe(
          false
        );
        expect(events).toHaveBeenCalledWith(null, event);
      });

      test('checks the find access of the resource by default', async () => {
        const checkAccess = jest.fn().mockReturnValue(false);
        define(policy({ checkAccess }), 'Post', 'override');
        const Service = createService({ modelName: 'Post' });

        await expect(new Service().checkEventAccess(event)).resolves.toBe(
          false
        );
        expect(checkAccess).toHaveBeenCalledWith(null, event.current, 'find');
      });

      test('matches the read restrictions against the resource', async () => {
        const Service = createService({ modelName: 'Post' });
        const service = new Service();

        define(
          policy({ readRestrictions: () => ({ authorId: 7 }) }),
          'Post',
          'override'
        );
        await expect(service.checkEventAccess(event)).resolves.toBe(true);

        define(
          policy({ readRestrictions: () => ({ authorId: { in: [1, 2] } }) }),
          'Post',
          'override'
        );
        await expect(service.checkEventAccess(event)).resolves.toBe(false);
      });

      test('matches a relation restriction with the database', async () => {
        define(
          policy({
            readRestrictions: () => ({ author: { is: { teamId: 3 } } })
          }),
          'Post',
          'override'
        );
        const Service = createService({ modelName: 'Post' });
        const service = new Service();

        db.setResult('Post', 'count', 0);
        await expect(service.checkEventAccess(event)).resolves.toBe(false);
        expect(db.lastQuery('count').args.where).toEqual({
          AND: [{ id: 1 }, { author: { is: { teamId: 3 } } }]
        });

        // A deleted resource is no longer in the database
        await expect(
          service.checkEventAccess({ ...event, action: 'delete' })
        ).resolves.toBe(false);

        db.setResult('Post', 'count', 1);
        await expect(service.checkEventAccess(event)).resolves.toBe(true);
      });

      test('grants every event with internal access', async () => {
        define(policy({ events: () => false }), 'Post', 'override');
        const Service = createService({ modelName: 'Post' });

        await expect(
          withoutPolicies(() => new Service().checkEventAccess(event))
        ).resolves.toBe(true);
      });
    });

    test("skips the policies for the application's own calls, outside of a request", async () => {
      const readRestrictions = jest.fn().mockReturnValue({ authorId: 7 });
      define(
        policy({ readRestrictions, checkAccess: () => false }),
        'Post',
        'override'
      );
      const Service = createService({ modelName: 'Post' });

      await expect(
        runAsSystem(() => new Service().find(1))
      ).resolves.toMatchObject({ id: 1 });

      expect(readRestrictions).not.toHaveBeenCalled();
      expect(db.lastQuery('findFirst').args.where).toEqual({ id: 1 });
    });

    test('applies the read restrictions of the policy', async () => {
      define(
        policy({ readRestrictions: () => ({ authorId: 7 }) }),
        'Post',
        'override'
      );
      const Service = createService({ modelName: 'Post' });

      await new Service().find(1);

      expect(db.lastQuery('findFirst').args.where).toEqual({
        id: 1,
        authorId: 7
      });
    });

    test('passes the action and data to the read restrictions', async () => {
      const readRestrictions = jest.fn().mockReturnValue({});
      define(policy({ readRestrictions }), 'Post', 'override');
      const Service = createService({ modelName: 'Post' });

      await new Service().find(1);

      expect(readRestrictions).toHaveBeenCalledWith(null, 1, 'find');
    });

    test('applies the write restrictions of the policy', async () => {
      define(
        policy({ writeRestrictions: () => ({ authorId: 7 }) }),
        'Post',
        'override'
      );
      const Service = createService({ modelName: 'Post' });

      await new Service().create({ title: 'First' } as any);

      expect(db.lastQuery('create').args.data.authorId).toBe(7);
    });

    test('denies the action when the policy check fails', async () => {
      define(policy({ checkAccess: () => false }), 'Post', 'override');
      const Service = createService({ modelName: 'Post' });

      await expect(new Service().find(1)).rejects.toMatchObject({
        code: ErrorCode.ResourceForbidden
      });
    });

    test('allows the action when the policy check passes', async () => {
      define(policy({ checkAccess: () => true }), 'Post', 'override');
      const Service = createService({ modelName: 'Post' });

      await expect(new Service().find(1)).resolves.toMatchObject({ id: 1 });
    });

    test('awaits an async policy check', async () => {
      define(policy({ checkAccess: async () => false }), 'Post', 'override');
      const Service = createService({ modelName: 'Post' });

      await expect(new Service().find(1)).rejects.toMatchObject({
        code: ErrorCode.ResourceForbidden
      });
    });

    test('awaits async restrictions', async () => {
      define(
        policy({
          readRestrictions: async () => ({ authorId: 7 }),
          writeRestrictions: async () => null
        }),
        'Post',
        'override'
      );
      const Service = createService({ modelName: 'Post' });
      const service = new Service();

      await service.find(1);
      expect(db.lastQuery('findFirst').args.where).toEqual({
        id: 1,
        authorId: 7
      });

      // A restriction resolving to nothing restricts nothing
      await service.create({ title: 'First' } as any);
      expect(db.lastQuery('create').args.data.title).toBe('First');
    });

    test('skips the policy with internal access', async () => {
      const readRestrictions = jest.fn().mockReturnValue({ authorId: 7 });
      const writeRestrictions = jest.fn().mockReturnValue({ authorId: 7 });
      const checkAccess = jest.fn().mockReturnValue(false);
      define(
        policy({ readRestrictions, writeRestrictions, checkAccess }),
        'Post',
        'override'
      );
      const Service = createService({ modelName: 'Post' });
      const service = new Service();

      await expect(
        withoutPolicies(() => service.find(1))
      ).resolves.toMatchObject({ id: 1 });
      await withoutPolicies(() => service.create({ title: 'First' } as any));

      expect(db.lastQuery('findFirst').args.where).toEqual({ id: 1 });
      expect(db.lastQuery('create').args.data.authorId).toBeUndefined();
      expect(readRestrictions).not.toHaveBeenCalled();
      expect(writeRestrictions).not.toHaveBeenCalled();
      expect(checkAccess).not.toHaveBeenCalled();
    });

    test('applies the policy again after the internal access ends', async () => {
      define(policy({ checkAccess: () => false }), 'Post', 'override');
      const Service = createService({ modelName: 'Post' });
      const service = new Service();

      await withoutPolicies(() => service.find(1));

      await expect(service.find(1)).rejects.toMatchObject({
        code: ErrorCode.ResourceForbidden
      });
    });

    test('works for a resource that has no policy at all', async () => {
      // Most framework resources ship without one, so a missing policy must not fail the request
      context.resource.policies.delete('Post');
      const Service = createService({ modelName: 'Post' });
      const service = new Service();

      await expect(service.find(1)).resolves.toMatchObject({ id: 1 });
      await expect(service.query()).resolves.toMatchObject({
        items: [{ id: 1 }]
      });
      await expect(
        service.create({ title: 'First' } as any)
      ).resolves.toMatchObject({ id: 1 });
      await expect(
        service.update(1, { title: 'Updated' } as any)
      ).resolves.toMatchObject({ id: 1 });
    });

    test('falls back to no restrictions when the policy has none', async () => {
      const Service = createService({ modelName: 'Post' });

      await new Service().find(1);

      expect(db.lastQuery('findFirst').args.where).toEqual({ id: 1 });
    });
  });
});
