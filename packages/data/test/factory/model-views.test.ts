import { ErrorCode, schemaNode } from '@appweaver/common';
import { linkModels, resetContext } from '@appweaver/testing';
import { createModel } from '../../factory/create-model';

describe('createModel views', () => {
  beforeEach(() => resetContext());
  afterAll(() => resetContext());

  const properties = (schema: any, name: string) =>
    Object.keys(schemaNode(schema).$defs[name].properties).sort();

  const define = () => {
    createModel({
      name: 'User',
      scalars: { email: { type: 'string' }, name: { type: 'string' } },
      views: { public: { read: { pick: ['id', 'name'] } } }
    });
    const post = createModel({
      name: 'Post',
      scalars: {
        title: { type: 'string' },
        status: { type: 'string' },
        viewCount: { type: 'int', default: 0 }
      },
      relations: {
        author: {
          model: 'User',
          type: 'manyToOne',
          output: { type: 'always', view: 'public' }
        }
      },
      update: { operations: { viewCount: ['set', 'increment'] } },
      views: {
        public: {
          read: { omit: ['status'], audit: false },
          write: {
            pick: ['viewCount'],
            operations: { viewCount: ['increment'] }
          }
        }
      }
    });
    linkModels();
    return post;
  };

  test('builds the narrower schemas of a view under its own names', () => {
    const post = define();
    const view = post.views!.public;

    expect(view.name).toBe('PostPublic');
    expect(view.view).toBe('public');
    expect(properties(view.readOneModel, 'PostPublicSingle')).toEqual([
      'author',
      'id',
      'title',
      'viewCount'
    ]);
    expect(properties(view.updateOneModel, 'PostPublicUpdate')).toEqual([
      'viewCount'
    ]);
    expect(properties(post.readOneModel, 'PostSingle')).toContain('status');
  });

  test('reads a relation through the view of the related model', () => {
    const post = define();
    const author = JSON.stringify(
      schemaNode(post.readOneModel).$defs.PostSingle.properties.author
    );

    expect(author).toContain('"name"');
    expect(author).not.toContain('"email"');
  });

  test('refuses a relation to a view the related model does not declare', () => {
    createModel({ name: 'Tag', scalars: { name: { type: 'string' } } });
    expect(() =>
      createModel({
        name: 'Note',
        relations: {
          tag: {
            model: 'Tag',
            type: 'manyToOne',
            output: { type: 'always', view: 'public' }
          }
        }
      })
    ).toThrow("the view 'public' of Tag");
  });

  test('refuses a view naming a field the model does not have', () => {
    expect(() =>
      createModel({
        name: 'Tag',
        scalars: { name: { type: 'string' } },
        views: { public: { read: { omit: ['secret'] } } }
      })
    ).toThrow(
      expect.objectContaining({
        code: ErrorCode.ConfigurationInvalid,
        message: expect.stringContaining("names 'secret'")
      })
    );
  });

  describe('write operations', () => {
    const post =
      (
        operations: Record<string, any>,
        write: Record<string, any> = { pick: ['viewCount'] }
      ) =>
      () =>
        createModel({
          name: 'Post',
          scalars: {
            title: { type: 'string' },
            viewCount: { type: 'int', default: 0 },
            likes: { type: 'int', default: 0 }
          },
          update: { operations: { viewCount: ['increment'] } },
          views: { public: { write: { ...write, operations } } }
        } as any);

    test('accepts the operations the model allows the field', () => {
      expect(post({ viewCount: ['increment'] })).not.toThrow();
      resetContext();
      expect(post({ likes: ['increment'] }, { pick: ['likes'] })).not.toThrow();
    });

    test('rejects an operation the model refuses the field', () => {
      expect(post({ viewCount: ['set', 'increment'] })).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining(
            "The write operations of 'Post.viewCount' in the view 'public' must be among the update operations of the model (increment), not set"
          )
        })
      );
    });

    test('rejects the operations of a field the view does not write or that is not numeric', () => {
      for (const run of [
        post({ likes: ['increment'] }),
        post({ title: ['increment'] }, { pick: ['title'] }),
        post({ viewCount: [] }),
        post({ viewCount: ['multiply'] })
      ]) {
        resetContext();
        expect(run).toThrow(
          expect.objectContaining({ code: ErrorCode.ConfigurationInvalid })
        );
      }
    });
  });
});
