import { createModel } from '../../../factory/create-model';
import {
  applyRelatedChangePolicies,
  assertAccessibleRelationTargets,
  mapRelationActions,
  mapRelationInclusions
} from '../../../resource/utils/relation-util';
import { resetContext } from '@appweaver/testing';
import { linkModels } from '@appweaver/testing';

describe('relation-util', () => {
  beforeEach(() => {
    resetContext();
  });

  describe('mapRelationInclusions', () => {
    /** Defines the Category tree, with the given output config on `parent`. */
    const categoryTree = (output: any): void => {
      createModel({
        name: 'Category',
        scalars: { name: { type: 'string' } },
        relations: {
          parent: {
            model: 'Category',
            type: 'oneToMany',
            mappedBy: 'children',
            owner: true,
            required: false,
            output
          },
          children: {
            model: 'Category',
            type: 'oneToMany',
            mappedBy: 'parent',
            output: { type: 'none' }
          }
        }
      });
      linkModels();
    };

    test('includes a relation of another model one level deep', () => {
      createModel({ name: 'User', scalars: { email: { type: 'string' } } });
      createModel({
        name: 'Post',
        relations: {
          author: { model: 'User', type: 'oneToMany', owner: true }
        }
      });
      linkModels();

      expect(mapRelationInclusions('Post', 'find')).toEqual({ author: true });
    });

    test('leaves the relations and files the read option excludes out', () => {
      createModel({ name: 'User', scalars: { email: { type: 'string' } } });
      createModel({
        name: 'Post',
        relations: {
          author: { model: 'User', type: 'oneToMany', owner: true },
          editor: { model: 'User', type: 'oneToMany', owner: true }
        },
        files: { cover: {} },
        read: { omit: ['author', 'cover'] }
      });
      linkModels();

      expect(mapRelationInclusions('Post', 'find')).toEqual({ editor: true });
    });

    test('repeats a self referencing relation up to its max depth', () => {
      categoryTree({ type: 'always', maxDepth: 3 });

      expect(mapRelationInclusions('Category', 'find')).toEqual({
        parent: { include: { parent: { include: { parent: true } } } }
      });
    });

    test('reads no further than the relation itself at a max depth of one', () => {
      categoryTree({ type: 'always', maxDepth: 1 });

      expect(mapRelationInclusions('Category', 'find')).toEqual({
        parent: true
      });
    });

    test('reads no further than the relation itself by default', () => {
      categoryTree({ type: 'always' });

      expect(mapRelationInclusions('Category', 'find')).toEqual({
        parent: true
      });
    });

    test('leaves a relation between two models unrepeated', () => {
      createModel({ name: 'User', scalars: { email: { type: 'string' } } });
      createModel({
        name: 'Post',
        relations: {
          author: {
            model: 'User',
            type: 'oneToMany',
            owner: true,
            output: { type: 'always', maxDepth: 5 }
          }
        }
      });
      linkModels();

      expect(mapRelationInclusions('Post', 'find')).toEqual({ author: true });
    });

    test('replaces the repetition with an include naming the same relation', () => {
      categoryTree({
        type: 'always',
        maxDepth: 5,
        include: { parent: { type: 'always', maxDepth: 2 } }
      });

      expect(mapRelationInclusions('Category', 'find')).toEqual({
        parent: { include: { parent: { include: { parent: true } } } }
      });
    });

    test('applies the max depth of a nested include to its own model', () => {
      categoryTree({ type: 'always', maxDepth: 1 });
      createModel({
        name: 'Post',
        relations: {
          category: {
            model: 'Category',
            type: 'oneToMany',
            owner: true,
            output: {
              type: 'always',
              include: { parent: { type: 'always', maxDepth: 3 } }
            }
          }
        }
      });
      linkModels();

      expect(mapRelationInclusions('Post', 'find')).toEqual({
        category: {
          include: {
            parent: { include: { parent: { include: { parent: true } } } }
          }
        }
      });
    });

    test('keeps a relation excluded from the output out of the inclusions', () => {
      categoryTree({ type: 'always', maxDepth: 1 });

      expect(mapRelationInclusions('Category', 'find')).not.toHaveProperty(
        'children'
      );
    });

    test('counts a relation configured with an output count', () => {
      createModel({
        name: 'Category',
        scalars: { name: { type: 'string' } },
        relations: {
          children: {
            model: 'Category',
            type: 'oneToMany',
            mappedBy: 'parent',
            output: { type: 'none', count: true }
          },
          parent: {
            model: 'Category',
            type: 'oneToMany',
            mappedBy: 'children',
            owner: true,
            required: false,
            output: { type: 'none' }
          }
        }
      });
      linkModels();

      expect(mapRelationInclusions('Category', 'find')).toEqual({
        _count: { select: { children: true } }
      });
    });

    test('includes a file field without reading further into it', () => {
      createModel({ name: 'Post', files: { coverImage: {} } });
      linkModels();

      expect(mapRelationInclusions('Post', 'find')).toEqual({
        coverImage: true
      });
    });

    describe('soft deleted relations', () => {
      beforeEach(() => {
        createModel({ name: 'User', softDelete: true });
        createModel({ name: 'Tag', softDelete: true });
        createModel({
          name: 'Comment',
          softDelete: true,
          relations: {
            post: {
              model: 'Post',
              type: 'oneToMany',
              owner: true,
              mappedBy: 'comments'
            },
            tags: { model: 'Tag', type: 'manyToMany' }
          }
        });
        createModel({
          name: 'Post',
          relations: {
            author: { model: 'User', type: 'oneToMany', owner: true },
            comments: {
              model: 'Comment',
              type: 'oneToMany',
              mappedBy: 'post',
              output: {
                type: 'always',
                count: true,
                include: { tags: { type: 'always' } }
              }
            }
          }
        });
        linkModels();
      });

      test('reads only the live records of a list relation', () => {
        expect(mapRelationInclusions('Post', 'find')).toMatchObject({
          comments: {
            where: { deletedAt: null },
            include: { tags: { where: { deletedAt: null } } }
          }
        });
      });

      test('counts only the live related records', () => {
        expect(mapRelationInclusions('Post', 'find')._count).toEqual({
          select: { comments: { where: { deletedAt: null } } }
        });
      });

      test('includes a single relation unfiltered', () => {
        expect(mapRelationInclusions('Post', 'find').author).toBe(true);
      });
    });
  });

  describe('mapRelationActions', () => {
    beforeEach(() => {
      createModel({
        name: 'Post',
        scalars: { title: { type: 'string' } },
        relations: {
          tags: { model: 'Tag', type: 'manyToMany', mappedBy: 'posts' }
        }
      });
      createModel({
        name: 'Tag',
        scalars: { name: { type: 'string' } },
        relations: {
          posts: { model: 'Post', type: 'manyToMany', mappedBy: 'tags' }
        }
      });
      linkModels();
    });

    test('connects the related records of a list', () => {
      const relations = mapRelationActions('Post', 'create', { tags: [1, 2] });

      expect(relations.tags).toEqual({ connect: [{ id: 1 }, { id: 2 }] });
    });

    test('maps an empty list of a create to no action', () => {
      const relations = mapRelationActions('Post', 'create', { tags: [] });

      // Present, so it replaces the raw list in the write data
      expect(relations).toHaveProperty('tags');
      expect(relations.tags).toBeUndefined();
    });

    test('disconnects every related record for an empty list of an update', () => {
      const relations = mapRelationActions(
        'Post',
        'update',
        { tags: [] },
        { tags: [{ id: 1 }, { id: 2 }] }
      );

      expect(relations.tags).toEqual({ disconnect: [{ id: 1 }, { id: 2 }] });
    });

    test('maps an empty list of an update without related records to no action', () => {
      const relations = mapRelationActions(
        'Post',
        'update',
        { tags: [] },
        { tags: [] }
      );

      expect(relations).toHaveProperty('tags');
      expect(relations.tags).toBeUndefined();
    });
  });

  describe('assertAccessibleRelationTargets', () => {
    const defineModels = () => {
      createModel({ name: 'Tag', scalars: { slug: { type: 'string' } } });
      createModel({ name: 'Category', scalars: { name: { type: 'string' } } });
      createModel({ name: 'Task', scalars: { title: { type: 'string' } } });
      createModel({
        name: 'Project',
        relations: {
          category: {
            model: 'Category',
            type: 'manyToOne',
            mappedBy: 'projects'
          },
          tags: {
            model: 'Tag',
            type: 'manyToMany',
            input: { type: 'all', allowCreate: true, uniqueKey: 'slug' }
          },
          tasks: {
            model: 'Task',
            type: 'oneToMany',
            mappedBy: 'project',
            input: { type: 'all', allowUpdate: true }
          }
        }
      });
      linkModels();
    };
    const hidden = { secret: false };

    /** The delegates of the related models, counting the records of `visible` matching a where clause. */
    const delegates = (visible: Record<string, number>) => {
      const count = jest.fn(async ({ where }: any) => {
        const ids: unknown[] = where.AND?.[0]?.id?.in ?? [];
        return where.AND ? ids.filter((id) => visible[String(id)]).length : 0;
      });
      return { delegateOf: () => ({ count }), count };
    };

    test('rejects a connect to a record the restrictions hide, like a missing one', async () => {
      defineModels();
      const { delegateOf, count } = delegates({ 1: 1 });
      const restrictionsOf = jest.fn().mockResolvedValue(hidden);

      await expect(
        assertAccessibleRelationTargets(
          delegateOf,
          'Project',
          { category: { connect: { id: 2 } } },
          restrictionsOf
        )
      ).rejects.toMatchObject({
        code: 'RESOURCE_INVALID_RELATION',
        details: { model: 'Project', relation: 'category' }
      });
      expect(restrictionsOf).toHaveBeenCalledWith(
        'Category',
        undefined,
        'query'
      );
      expect(count).toHaveBeenCalledWith({
        where: { AND: [{ id: { in: [2] } }, hidden] }
      });
      await expect(
        assertAccessibleRelationTargets(
          delegateOf,
          'Project',
          { category: { connect: { id: 1 } }, tags: { connect: [{ id: 1 }] } },
          restrictionsOf
        )
      ).resolves.toBeUndefined();
    });

    test('leaves the records the current record holds connected unchecked', async () => {
      defineModels();
      const { delegateOf, count } = delegates({});
      const restrictionsOf = jest.fn().mockResolvedValue(hidden);

      await assertAccessibleRelationTargets(
        delegateOf,
        'Project',
        { tags: { connect: [{ id: 4 }] } },
        restrictionsOf,
        { tags: [{ id: 4 }] }
      );

      expect(count).not.toHaveBeenCalled();
    });

    test('rejects a connect-or-create matching an existing record the restrictions hide', async () => {
      defineModels();
      const count = jest
        .fn()
        .mockImplementation(async ({ where }: any) => (where.OR ? 1 : 0));
      const restrictionsOf = jest.fn().mockResolvedValue(hidden);
      const actions = {
        tags: {
          connectOrCreate: [
            { where: { slug: 'restricted' }, create: { slug: 'restricted' } }
          ]
        }
      };

      await expect(
        assertAccessibleRelationTargets(
          () => ({ count }),
          'Project',
          actions,
          restrictionsOf
        )
      ).rejects.toMatchObject({ code: 'RESOURCE_INVALID_RELATION' });
      expect(count).toHaveBeenCalledWith({
        where: { AND: [{ OR: [{ slug: 'restricted' }] }, hidden] }
      });

      // A missing record is created
      count.mockResolvedValue(0);
      await expect(
        assertAccessibleRelationTargets(
          () => ({ count }),
          'Project',
          actions,
          restrictionsOf
        )
      ).resolves.toBeUndefined();
    });

    test('queries nothing for a related model without restrictions', async () => {
      defineModels();
      const { delegateOf, count } = delegates({});

      await assertAccessibleRelationTargets(
        delegateOf,
        'Project',
        { category: { connect: { id: 2 } }, tasks: { connect: [{ id: 3 }] } },
        jest.fn().mockResolvedValue({})
      );

      expect(count).not.toHaveBeenCalled();
    });
  });

  describe('applyRelatedChangePolicies', () => {
    const defineModels = () => {
      createModel({
        name: 'Task',
        scalars: { title: { type: 'string' }, done: { type: 'boolean' } },
        views: { brief: { read: { omit: ['title'] } } }
      });
      createModel({ name: 'Owner', scalars: { name: { type: 'string' } } });
      createModel({
        name: 'Project',
        relations: {
          owner: {
            model: 'Owner',
            type: 'oneToMany',
            owner: true,
            required: false
          },
          tasks: {
            model: 'Task',
            type: 'oneToMany',
            mappedBy: 'project',
            input: { type: 'all', allowUpdate: true },
            output: { type: 'always', view: 'brief' }
          }
        }
      });
      linkModels();
    };
    const open = { done: false };
    const policyOf = (restrictions?: Record<string, any>) => ({
      restrictionsOf: jest.fn().mockResolvedValue(restrictions),
      assertAccess: jest.fn().mockResolvedValue(undefined),
      updateDataOf: jest.fn(async (_model, _view, _id, data) => ({
        ...data,
        editedBy: 'me'
      }))
    });

    test('checks the held records in memory and reads the others in one query', async () => {
      defineModels();
      const findMany = jest.fn().mockResolvedValue([{ id: 3, done: false }]);
      const count = jest.fn();
      const policy = policyOf(open);
      const actions: any = {
        tasks: {
          update: [
            { where: { id: 1 }, data: { title: 'a' } },
            { where: { id: 3 }, data: { title: 'c' } }
          ],
          disconnect: [{ id: 2 }]
        }
      };

      await applyRelatedChangePolicies(
        () => ({ findMany, count }),
        'Project',
        actions,
        policy,
        {
          tasks: [
            { id: 1, done: false },
            { id: 2, done: false }
          ]
        }
      );

      expect(policy.restrictionsOf).toHaveBeenCalledWith(
        'Task',
        'brief',
        'update'
      );
      expect(findMany).toHaveBeenCalledTimes(1);
      expect(findMany).toHaveBeenCalledWith({
        where: { AND: [{ id: { in: [3] } }, open] }
      });
      expect(count).not.toHaveBeenCalled();
      expect(policy.assertAccess.mock.calls.map((call) => call[3])).toEqual([
        { id: 1, done: false },
        { id: 2, done: false },
        { id: 3, done: false }
      ]);
      expect(actions.tasks.update).toEqual([
        { where: { id: 1 }, data: { title: 'a', editedBy: 'me' } },
        { where: { id: 3 }, data: { title: 'c', editedBy: 'me' } }
      ]);
    });

    test('applies the write restrictions to a record a connect-or-create moves, not to a held one', async () => {
      defineModels();
      const findMany = jest.fn().mockResolvedValue([
        { id: 1, title: 'a' },
        { id: 2, title: 'b' }
      ]);
      const policy = policyOf();
      policy.updateDataOf.mockImplementation(async (_model, _view, id) => {
        throw new Error(`Refused ${id}`);
      });
      const run = (title: string) =>
        applyRelatedChangePolicies(
          () => ({ findMany }),
          'Project',
          {
            tasks: {
              connectOrCreate: [{ where: { title }, create: { title } }]
            }
          },
          policy,
          { tasks: [{ id: 1 }] }
        );

      await expect(run('b')).rejects.toThrow('Refused 2');
      expect(policy.assertAccess.mock.calls.map((call) => call[3].id)).toEqual([
        2
      ]);
      expect(policy.updateDataOf.mock.calls).toEqual([
        ['Task', 'brief', 2, {}]
      ]);

      findMany.mockResolvedValue([{ id: 1, title: 'a' }]);
      await expect(run('a')).resolves.toBeUndefined();
    });

    test('rejects a record the restrictions hide or the database does not hold', async () => {
      defineModels();
      const findMany = jest.fn().mockResolvedValue([]);
      const policy = policyOf(open);
      const run = (actions: any, held: object[]) =>
        applyRelatedChangePolicies(
          () => ({ findMany }),
          'Project',
          actions,
          policy,
          { tasks: held }
        );

      await expect(
        run({ tasks: { delete: [{ id: 1 }] } }, [{ id: 1, done: true }])
      ).rejects.toMatchObject({
        code: 'RESOURCE_INVALID_RELATION',
        details: { model: 'Project', relation: 'tasks' }
      });
      expect(policy.restrictionsOf).toHaveBeenCalledWith(
        'Task',
        'brief',
        'delete'
      );
      await expect(
        run({ tasks: { update: { where: { id: 9 }, data: {} } } }, [])
      ).rejects.toMatchObject({ code: 'RESOURCE_INVALID_RELATION' });
      expect(policy.assertAccess).not.toHaveBeenCalled();
    });

    test('checks a connect setting the foreign key of the related record as an update of it', async () => {
      defineModels();
      const findMany = jest.fn().mockResolvedValue([{ id: 3, done: false }]);
      const policy = policyOf(open);
      const connect = (ids: number[]) =>
        applyRelatedChangePolicies(
          () => ({ findMany }),
          'Project',
          { tasks: { connect: ids.map((id) => ({ id })) } },
          policy,
          { tasks: [{ id: 1, done: true }] }
        );

      await connect([1, 3]);

      // The held record stays connected unchecked
      expect(findMany).toHaveBeenCalledWith({
        where: { AND: [{ id: { in: [3] } }, open] }
      });
      expect(policy.assertAccess).toHaveBeenCalledTimes(1);
      expect(policy.assertAccess).toHaveBeenCalledWith(
        'Task',
        'brief',
        'update',
        { id: 3, done: false }
      );
      expect(policy.updateDataOf).toHaveBeenCalledWith('Task', 'brief', 3, {});

      await expect(connect([3, 4])).rejects.toMatchObject({
        code: 'RESOURCE_INVALID_RELATION'
      });

      policy.assertAccess.mockRejectedValueOnce(new Error('denied'));
      await expect(connect([3])).rejects.toThrow('denied');
      policy.updateDataOf.mockRejectedValueOnce(new Error('refused'));
      await expect(connect([3])).rejects.toThrow('refused');
    });

    test('checks the existing record a connect-or-create moves', async () => {
      defineModels();
      const findMany = jest.fn().mockResolvedValue([{ id: 5 }]);
      const policy = policyOf();

      await applyRelatedChangePolicies(
        () => ({ findMany }),
        'Project',
        {
          tasks: {
            connectOrCreate: [{ where: { title: 'a' }, create: { title: 'a' } }]
          }
        },
        policy
      );

      expect(findMany).toHaveBeenCalledWith({
        where: { OR: [{ title: 'a' }] }
      });
      expect(policy.assertAccess).toHaveBeenCalledWith(
        'Task',
        'brief',
        'update',
        { id: 5 }
      );
    });

    test('leaves the disconnect of the side holding the key unchecked', async () => {
      defineModels();
      const policy = policyOf(open);

      await applyRelatedChangePolicies(
        () => ({}),
        'Project',
        { owner: { disconnect: { id: 1 } } },
        policy,
        { owner: { id: 1 } }
      );

      expect(policy.restrictionsOf).not.toHaveBeenCalled();
      expect(policy.assertAccess).not.toHaveBeenCalled();
    });
  });
});
