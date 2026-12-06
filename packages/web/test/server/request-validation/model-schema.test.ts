// The schemas of @appweaver/data, validated by the request validation of the server
import Fastify, { FastifyInstance } from 'fastify';
import { TObject } from 'typebox';
import {
  RelationInput,
  relinkResourceModels,
  RESOURCE_AUTH,
  RESOURCE_MODEL_TYPE,
  RESOURCE_NAME,
  RESOURCE_TYPE,
  resourceModelProps,
  schemaNode
} from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { createModel } from '@appweaver/data';
import { resetContext } from '@appweaver/testing';
import { linkModels } from '@appweaver/testing';
import { errorHandler } from '../../../errors/error-handler';
import { requestValidation } from '../../../server/request-validation';

const properties = (schema: TObject) =>
  schema.properties as Record<string, any>;
const keys = (schema: TObject) => Object.keys(properties(schema));

/** Registers a User model as the auth model, which `createdById` references */
const authModel = (id: { type: 'int' | 'string' }) => {
  const model = createModel({ name: 'User', id });
  model[RESOURCE_AUTH] = true;
  return model;
};

/**
 * Builds a server validating a request body against a model schema with the
 * same options the application server uses, which reject every property the
 * schema it matches does not declare, and respond with the problem details of
 * the most relevant error. A relation item is validated against the exact
 * shapes the relation accepts: an id, an inline update, or an inline create.
 */
async function server(schemaName: string): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    ...requestValidation()
  });
  app.setErrorHandler(errorHandler);

  const added = new Set<string>();
  for (const model of context.resource.models.values()) {
    for (const [suffix, property] of Object.entries(resourceModelProps)) {
      const name = `${model.name}${suffix}`;
      const schema = schemaNode(model[property]).$defs?.[name];
      if (schema && !added.has(name)) {
        added.add(name);
        app.addSchema({ ...schema, $id: name });
      }
    }
  }

  app.post(
    '/',
    { schema: { body: { $ref: schemaName } } },
    // Echoes the validated body, so the test can assert on what survived
    async (request) => request.body as any
  );

  await app.ready();
  return app;
}

/** Sends the payload through request validation and returns what survived. */
async function validated(app: FastifyInstance, payload: any): Promise<any> {
  const response = await app.inject({
    method: 'POST',
    url: '/',
    payload
  });
  return { status: response.statusCode, body: response.json() };
}

/** Sends an invalid payload, returning the field errors of the response. */
async function rejected(app: FastifyInstance, payload: any): Promise<any[]> {
  const { status, body } = await validated(app, payload);
  expect(status).toBe(400);
  return body.errors.map(({ field, rule, message }: any) => ({
    field,
    rule,
    message
  }));
}

describe('create-model', () => {
  beforeEach(() => {
    resetContext();
  });

  afterAll(() => {
    resetContext();
  });

  describe('createModel', () => {
    test('returns a resource model registered in the context', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' } }
      });

      expect(model.name).toBe('Post');
      expect(model[RESOURCE_TYPE]).toBe(RESOURCE_MODEL_TYPE);
      expect(model[RESOURCE_NAME]).toBe('Post');
      expect(context.resource.models.get('Post')).toBe(model);
    });

    test('capitalizes the configured model name', () => {
      expect(createModel({ name: 'post' }).name).toBe('Post');
    });

    test('tags every generated schema with the resource name', () => {
      const model = createModel({ name: 'Post' });

      expect((model.readModel as any)[RESOURCE_NAME]).toBe('Post');
      expect((model.readOneModel as any)[RESOURCE_NAME]).toBe('Post');
      expect((model.createOneModel as any)[RESOURCE_NAME]).toBe('Post');
    });

    test('fails when the same name is registered twice, naming the files of both', () => {
      const first = createModel({ name: 'Post' });

      expect(() => createModel({ name: 'Post' })).toThrow(
        expect.objectContaining({
          code: 'CONTEXT_DEFINITION_DUPLICATE',
          message: expect.stringContaining(
            `in ${__filename} and in ${__filename}: extend the first one with extendModel('Post', ...)`
          )
        })
      );
      expect(context.resource.models.get('Post')).toBe(first);
    });

    test('replaces the model when the override flag is set', () => {
      createModel({ name: 'Post' });
      const second = createModel({ name: 'Post' }, { override: true });

      expect(context.resource.models.get('Post')).toBe(second);
    });
  });

  describe('id field', () => {
    test('adds an integer id by default', () => {
      const model = createModel({ name: 'Post' });

      expect(properties(model.readModel).id.type).toBe('integer');
    });

    test('supports a string id', () => {
      const model = createModel({ name: 'Post', id: { type: 'string' } });

      expect(properties(model.readModel).id.type).toBe('string');
    });

    test('keeps the id out of the create and update models', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' } }
      });

      expect(keys(model.createOneModel)).not.toContain('id');
      expect(keys(model.updateOneModel)).not.toContain('id');
    });

    test('infers a string id from a string generator alone', () => {
      const model = createModel({
        name: 'Post',
        id: { generator: 'cuid()' }
      });

      expect(properties(model.readModel).id.type).toBe('string');
    });

    test('exposes the id model used as the route path parameter', () => {
      const intModel = createModel({ name: 'Post' });
      const stringModel = createModel({
        name: 'Comment',
        id: { type: 'string' }
      });

      expect(properties(intModel.idModel).id.type).toBe('integer');
      expect(properties(stringModel.idModel).id.type).toBe('string');
    });

    test('builds a separate id model per resource', () => {
      const first = createModel({ name: 'Post' });
      const second = createModel({ name: 'User' });

      expect(first.idModel).not.toBe(second.idModel);
      expect((first.idModel as any)[RESOURCE_NAME]).toBe('Post');
      expect((second.idModel as any)[RESOURCE_NAME]).toBe('User');
    });

    test('types the relation update model id after the model id', () => {
      const model = createModel({ name: 'Comment', id: { type: 'string' } });

      expect(properties(model.relationUpdateModel).id.type).toBe('string');
    });
  });

  describe('scalar fields', () => {
    test('maps the scalar types to schema types', () => {
      const model = createModel({
        name: 'Post',
        scalars: {
          title: { type: 'string' },
          views: { type: 'int' },
          rating: { type: 'float' },
          enabled: { type: 'boolean' },
          publishedAt: { type: 'dateTime' },
          metadata: { type: 'json' }
        }
      });

      const props = properties(model.readModel);
      expect(props.title.type).toBe('string');
      expect(props.views.type).toBe('integer');
      expect(props.rating.type).toBe('number');
      expect(props.enabled.type).toBe('boolean');
      expect(props.publishedAt.format).toBe('date-time');
      expect(props.metadata).toBeDefined();
    });

    test('applies the string constraints', () => {
      const model = createModel({
        name: 'Post',
        scalars: {
          title: {
            type: 'string',
            minLength: 3,
            maxLength: 100,
            pattern: '^[a-z]+$',
            example: 'title'
          }
        }
      });

      const title = properties(model.readModel).title;
      expect(title.minLength).toBe(3);
      expect(title.maxLength).toBe(100);
      expect(title.pattern).toBe('^[a-z]+$');
      expect(title.example).toBe('title');
    });

    test('applies the numeric constraints', () => {
      const model = createModel({
        name: 'Post',
        scalars: { views: { type: 'int', minimum: 0, maximum: 100 } }
      });

      const views = properties(model.readModel).views;
      expect(views.minimum).toBe(0);
      expect(views.maximum).toBe(100);
    });

    test('builds an enum schema from the configured values', () => {
      const model = createModel({
        name: 'Post',
        scalars: { status: { type: 'enum', values: ['draft', 'published'] } }
      });

      expect(properties(model.readModel).status.enum).toEqual([
        'draft',
        'published'
      ]);
    });

    test('wraps array scalars in an array schema', () => {
      const model = createModel({
        name: 'Post',
        scalars: { tags: { type: 'string', array: true } }
      });

      const tags = properties(model.readModel).tags;
      expect(tags.type).toBe('array');
      expect(tags.items.type).toBe('string');
    });

    test('makes optional scalars nullable', () => {
      const model = createModel({
        name: 'Post',
        scalars: {
          title: { type: 'string' },
          subtitle: { type: 'string', required: false }
        }
      });

      expect(properties(model.readModel).subtitle.nullable).toBe(true);
      expect(model.readModel.required).toContain('title');
      expect(model.readModel.required).not.toContain('subtitle');
    });

    test('makes scalars with a default optional in the create model', () => {
      const model = createModel({
        name: 'Post',
        scalars: {
          title: { type: 'string' },
          status: { type: 'string', default: 'draft' }
        }
      });

      expect(model.createOneModel.required).toEqual(['title']);
    });

    test('makes every scalar optional in the update model', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' }, views: { type: 'int' } }
      });

      expect(model.updateOneModel.required ?? []).toEqual([]);
    });

    test('requires the scalars without a default value in the replace model', () => {
      const model = createModel({
        name: 'Post',
        scalars: {
          title: { type: 'string' },
          status: { type: 'string', default: 'draft' },
          summary: { type: 'string', required: false }
        }
      });

      expect(keys(model.replaceOneModel)).toEqual([
        'title',
        'status',
        'summary'
      ]);
      expect(model.replaceOneModel.required).toEqual(['title']);
    });

    test('removes hidden scalars from the input and output models', () => {
      const model = createModel({
        name: 'User',
        scalars: {
          email: { type: 'string' },
          passwordHash: { type: 'string', hidden: true }
        }
      });

      expect(keys(model.readModel)).toContain('passwordHash');
      expect(keys(model.readOneModel)).not.toContain('passwordHash');
      expect(keys(model.readManyModel)).not.toContain('passwordHash');
      expect(keys(model.createOneModel)).not.toContain('passwordHash');
      expect(keys(model.updateOneModel)).not.toContain('passwordHash');
    });
  });

  describe('audit fields', () => {
    test('adds the audit fields by default', () => {
      const model = createModel({ name: 'Post' });

      expect(keys(model.readModel)).toEqual(
        expect.arrayContaining(['updatedAt', 'createdAt', 'createdById'])
      );
    });

    test('omits the disabled audit fields', () => {
      const model = createModel({
        name: 'Post',
        audit: { createdById: false, updatedAt: false }
      });

      const readKeys = keys(model.readModel);
      expect(readKeys).toContain('createdAt');
      expect(readKeys).not.toContain('createdById');
      expect(readKeys).not.toContain('updatedAt');
    });

    test('keeps the audit fields out of the input models', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' } }
      });

      expect(keys(model.createOneModel)).not.toContain('createdAt');
      expect(keys(model.updateOneModel)).not.toContain('createdAt');
    });

    test('types createdById after the integer id of the auth model', () => {
      authModel({ type: 'int' });
      const model = createModel({ name: 'Post' });

      expect(properties(model.readModel).createdById).toMatchObject({
        type: 'integer',
        nullable: true
      });
    });

    test('types createdById after the string id of the auth model', () => {
      authModel({ type: 'string' });
      const model = createModel({ name: 'Post' });

      expect(properties(model.readModel).createdById).toMatchObject({
        type: 'string',
        nullable: true
      });
    });

    test('resolves createdById when the auth model is loaded after this one', () => {
      const model = createModel({ name: 'Post' });
      authModel({ type: 'string' });

      relinkResourceModels(Object.fromEntries(context.resource.models));

      expect(properties(model.readModel).createdById).toMatchObject({
        type: 'string',
        nullable: true
      });
    });
  });

  describe('soft delete fields', () => {
    test('types the soft delete columns on the model as hidden fields', () => {
      authModel({ type: 'int' });
      const model = createModel({ name: 'Post', softDelete: true });

      expect(properties(model.readModel).deletedAt).toMatchObject({
        format: 'date-time',
        nullable: true,
        hidden: true
      });
      expect(properties(model.readModel).deletedById).toMatchObject({
        type: 'integer',
        nullable: true,
        hidden: true
      });
    });

    test('keeps the soft delete columns out of every request and response', () => {
      authModel({ type: 'int' });
      const model = createModel({ name: 'Post', softDelete: true });

      for (const schema of [
        model.readOneModel,
        model.readManyModel,
        model.createOneModel,
        model.updateOneModel
      ]) {
        expect(keys(schema)).not.toContain('deletedAt');
        expect(keys(schema)).not.toContain('deletedById');
      }
    });

    test('types only the deletion time without an auth model', () => {
      const model = createModel({ name: 'Post', softDelete: true });

      expect(keys(model.readModel)).toContain('deletedAt');
      expect(keys(model.readModel)).not.toContain('deletedById');
    });

    test('adds no soft delete columns to the other models', () => {
      authModel({ type: 'int' });
      const model = createModel({ name: 'Post' });

      expect(keys(model.readModel)).not.toContain('deletedAt');
      expect(keys(model.readModel)).not.toContain('deletedById');
    });
  });

  describe('operation restrictions', () => {
    test('picks only the configured read fields', () => {
      const model = createModel({
        name: 'Post',
        scalars: {
          title: { type: 'string' },
          content: { type: 'string' },
          secret: { type: 'string' }
        },
        read: { pick: ['title'] }
      });

      expect(keys(model.readOneModel)).toEqual(['title']);
    });

    test('omits the configured read fields', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' }, secret: { type: 'string' } },
        read: { omit: ['secret'] }
      });

      const readKeys = keys(model.readOneModel);
      expect(readKeys).toContain('title');
      expect(readKeys).not.toContain('secret');
    });

    test('omits the configured create fields', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' }, slug: { type: 'string' } },
        create: { omit: ['slug'] }
      });

      expect(keys(model.createOneModel)).toEqual(['title']);
    });

    test('picks only the configured update fields', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' }, slug: { type: 'string' } },
        update: { pick: ['title'] }
      });

      expect(keys(model.updateOneModel)).toEqual(['title']);
    });

    test('takes the replace fields from the update restrictions', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' }, slug: { type: 'string' } },
        create: { omit: ['title'] },
        update: { omit: ['slug'] }
      });

      expect(keys(model.replaceOneModel)).toEqual(['title']);
      expect(model.replaceOneModel.required).toEqual(['title']);
    });
  });

  describe('virtual fields', () => {
    test('adds virtual fields to the read and input models', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' } },
        virtual: { excerpt: { type: 'string' } }
      });

      expect(keys(model.readModel)).toContain('excerpt');
      expect(keys(model.virtualModel)).toEqual(['excerpt']);
      expect(keys(model.createOneModel)).toContain('excerpt');
    });

    test('excludes virtual fields marked as output only', () => {
      const model = createModel({
        name: 'Post',
        virtual: { excerpt: { type: 'string', input: { type: 'none' } } }
      });

      expect(keys(model.createOneModel)).not.toContain('excerpt');
      expect(keys(model.updateOneModel)).not.toContain('excerpt');
      expect(keys(model.readOneModel)).toContain('excerpt');
    });

    test('limits a virtual field to the create input', () => {
      const model = createModel({
        name: 'Post',
        virtual: { password: { type: 'string', input: { type: 'create' } } }
      });

      expect(keys(model.createOneModel)).toContain('password');
      expect(keys(model.updateOneModel)).not.toContain('password');
      expect(keys(model.replaceOneModel)).not.toContain('password');
    });

    test('keeps the virtual fields optional in the replace model', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' } },
        virtual: { password: { type: 'string', required: true } }
      });

      expect(keys(model.replaceOneModel)).toContain('password');
      expect(model.replaceOneModel.required).toEqual(['title']);
    });

    test('limits a virtual field to a single resource output', () => {
      const model = createModel({
        name: 'Post',
        virtual: { details: { type: 'string', output: { type: 'single' } } }
      });

      expect(keys(model.readOneModel)).toContain('details');
      expect(keys(model.readManyModel)).not.toContain('details');
    });

    test('excludes virtual fields hidden from every output', () => {
      const model = createModel({
        name: 'Post',
        virtual: { internal: { type: 'string', output: { type: 'none' } } }
      });

      expect(keys(model.readOneModel)).not.toContain('internal');
      expect(keys(model.readManyModel)).not.toContain('internal');
    });
  });

  describe('relations', () => {
    test('references the related model in the read model', () => {
      const model = createModel({
        name: 'Post',
        relations: { author: { model: 'User', type: 'oneToMany', owner: true } }
      });

      expect(properties(model.readModel).author.$ref).toBe('UserSingle');
      expect(properties(model.relationsModel).author.$ref).toBe('UserSingle');
    });

    test('treats a manyToOne relation as an owning oneToMany relation', () => {
      const model = createModel({
        name: 'Post',
        relations: { author: { model: 'User', type: 'manyToOne' } }
      });

      expect(model.config.relations?.author).toMatchObject({
        type: 'oneToMany',
        owner: true
      });
      expect(properties(model.readModel).author.$ref).toBe('UserSingle');
    });

    test('rejects a manyToOne relation that does not own the foreign key', () => {
      expect(() =>
        createModel({
          name: 'Post',
          relations: {
            author: { model: 'User', type: 'manyToOne', owner: false }
          }
        })
      ).toThrow(
        "Relation 'Post.author' of type 'manyToOne' holds the foreign key, so it cannot set 'owner: false'"
      );
    });

    test('builds an array reference for a list relation', () => {
      const model = createModel({
        name: 'User',
        relations: { posts: { model: 'Post', type: 'oneToMany' } }
      });

      const posts = properties(model.relationsModel).posts;
      expect(posts.type).toBe('array');
      expect(posts.items.$ref).toBe('PostSingle');
    });

    test('accepts an id or an id object as the relation input', () => {
      const model = createModel({
        name: 'Post',
        relations: { author: { model: 'User', type: 'oneToMany', owner: true } }
      });

      const author = properties(model.createOneModel).author;
      expect(author.anyOf).toHaveLength(2);
      expect(author.anyOf[0].properties.id).toBeDefined();
      expect(author.anyOf[1].type).toBe('integer');
    });

    test('types the relation input after the string id of the related model', () => {
      createModel({ name: 'User', id: { type: 'string' } });
      const model = createModel({
        name: 'Post',
        relations: { author: { model: 'User', type: 'oneToMany', owner: true } }
      });

      const author = properties(model.createOneModel).author;
      expect(author.anyOf[0].properties.id.type).toBe('string');
      expect(author.anyOf[1].type).toBe('string');
    });

    test('resolves the relation input id of a model loaded after this one', () => {
      // Post is built before User exists, so its relation input falls back to an
      // integer id until the relink pass runs
      const model = createModel({
        name: 'Post',
        relations: { author: { model: 'User', type: 'oneToMany', owner: true } }
      });
      expect(properties(model.createOneModel).author.anyOf[1].type).toBe(
        'integer'
      );

      createModel({ name: 'User', id: { type: 'string' } });
      relinkResourceModels(Object.fromEntries(context.resource.models));

      const author = properties(model.createOneModel).author;
      expect(author.anyOf[0].properties.id.type).toBe('string');
      expect(author.anyOf[1].type).toBe('string');
    });

    test('adds the inline create input when configured', () => {
      const model = createModel({
        name: 'Post',
        relations: {
          author: {
            model: 'User',
            type: 'oneToMany',
            owner: true,
            input: { type: 'all', allowCreate: true }
          }
        }
      });

      // An item with an id connects, one without it is created inline
      const author = properties(model.createOneModel).author;
      expect(author.anyOf).toHaveLength(3);
      expect(keys(author.anyOf[0])).toEqual(['id']);
      expect(author.anyOf[1].$ref).toBe('UserRelationCreate');
      expect(author.anyOf[2].type).toBe('integer');
    });

    test('adds the inline update input only to the update model', () => {
      const model = createModel({
        name: 'Post',
        relations: {
          author: {
            model: 'User',
            type: 'oneToMany',
            owner: true,
            input: { type: 'all', allowUpdate: true }
          }
        }
      });

      // Inline updates cannot be applied while the parent is created, so the
      // create input only connects existing records
      const createAuthor = properties(model.createOneModel).author;
      expect(createAuthor.anyOf[0].$ref).toBeUndefined();
      expect(keys(createAuthor.anyOf[0])).toEqual(['id']);

      const updateAuthor = properties(model.updateOneModel).author;
      expect(updateAuthor.anyOf).toHaveLength(2);
      expect(updateAuthor.anyOf[0].$ref).toBe('UserRelationUpdate');
      expect(updateAuthor.anyOf[1].type).toBe('integer');
    });

    test('accepts mixed connect and inline inputs for a list relation', () => {
      const model = createModel({
        name: 'Post',
        relations: {
          tags: {
            model: 'Tag',
            type: 'manyToMany',
            input: { type: 'all', allowCreate: true }
          }
        }
      });

      const tags = properties(model.createOneModel).tags;
      expect(tags.type).toBe('array');
      expect(tags.items.anyOf).toHaveLength(3);
      expect(tags.items.anyOf[1].$ref).toBe('TagRelationCreate');
    });

    test('accepts both inline writes in the update model', () => {
      const model = createModel({
        name: 'Post',
        relations: {
          tags: {
            model: 'Tag',
            type: 'manyToMany',
            input: { type: 'all', allowCreate: true, allowUpdate: true }
          }
        }
      });

      const tags = properties(model.updateOneModel).tags;
      expect(tags.items.anyOf.map((s: any) => s.$ref ?? s.type)).toEqual([
        'TagRelationUpdate',
        'TagRelationCreate',
        'integer'
      ]);
    });

    test('builds the relation input data models', () => {
      const model = createModel({
        name: 'Post',
        scalars: {
          title: { type: 'string' },
          secret: { type: 'string', hidden: true }
        }
      });

      expect(schemaNode(model.relationCreateModel).$id).toBe(
        'PostRelationCreate'
      );
      expect(keys(model.relationCreateModel)).toEqual(['title']);

      expect(schemaNode(model.relationUpdateModel).$id).toBe(
        'PostRelationUpdate'
      );
      expect(keys(model.relationUpdateModel)).toEqual(['id', 'title']);
      expect(model.relationUpdateModel.required).toEqual(['id']);
    });

    test('applies the field restrictions to the relation input data models', () => {
      const model = createModel({
        name: 'Post',
        scalars: {
          title: { type: 'string' },
          slug: { type: 'string' },
          views: { type: 'int' }
        },
        create: { omit: ['views'] },
        update: { pick: ['title', 'views'] }
      });

      expect(keys(model.relationCreateModel)).toEqual(['title', 'slug']);
      expect(keys(model.relationUpdateModel)).toEqual(['id', 'title', 'views']);
    });

    test('excludes a relation from the inputs when configured', () => {
      const model = createModel({
        name: 'Post',
        relations: {
          author: {
            model: 'User',
            type: 'oneToMany',
            owner: true,
            input: { type: 'none' }
          }
        }
      });

      expect(keys(model.createOneModel)).not.toContain('author');
      expect(keys(model.updateOneModel)).not.toContain('author');
    });

    test('excludes a relation from the outputs when configured', () => {
      const model = createModel({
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

      expect(keys(model.readOneModel)).not.toContain('author');
      expect(keys(model.readManyModel)).not.toContain('author');
    });

    test('adds a relation only to the single resource output', () => {
      const model = createModel({
        name: 'Post',
        relations: {
          comments: {
            model: 'Comment',
            type: 'oneToMany',
            output: { type: 'single' }
          }
        }
      });

      expect(keys(model.readOneModel)).toContain('comments');
      expect(keys(model.readManyModel)).not.toContain('comments');
    });

    test('adds a count field for a relation with count output', () => {
      const model = createModel({
        name: 'Post',
        relations: {
          comments: {
            model: 'Comment',
            type: 'oneToMany',
            output: { type: 'single', count: true }
          }
        }
      });

      expect(keys(model.readOneModel)).toContain('commentsCount');
      expect(properties(model.readOneModel).commentsCount.type).toBe('integer');
    });

    test('keeps relation, file, and count outputs optional', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' } },
        relations: {
          author: { model: 'User', type: 'oneToMany', owner: true },
          comments: {
            model: 'Comment',
            type: 'oneToMany',
            output: { type: 'always', count: true }
          }
        },
        files: { image: {} }
      });

      const required = model.readOneModel.required ?? [];
      expect(required).toContain('title');
      expect(required).not.toContain('author');
      expect(required).not.toContain('comments');
      expect(required).not.toContain('commentsCount');
      expect(required).not.toContain('image');
    });

    test('references the nullable variant of an optional relation model', () => {
      const model = createModel({
        name: 'Post',
        relations: {
          author: {
            model: 'User',
            type: 'oneToMany',
            owner: true,
            required: false
          }
        }
      });

      expect(properties(model.readOneModel).author.$ref).toBe(
        'UserSingleNullable'
      );
      expect(properties(model.readManyModel).author.$ref).toBe(
        'UserSingleNullable'
      );
      // The read model keeps the plain reference, which a query filter follows
      expect(properties(model.readModel).author.$ref).toBe('UserSingle');
    });

    test('builds the nullable variant as a union of the model and null', () => {
      const model = createModel({ name: 'Post' });

      expect(schemaNode(model.readOneNullableModel).$id).toBe(
        'PostSingleNullable'
      );
      expect(model.readOneNullableModel).toEqual(
        expect.objectContaining({
          anyOf: [
            expect.objectContaining({ $ref: 'PostSingle' }),
            expect.objectContaining({ type: 'null' })
          ]
        })
      );
    });

    test('references the nullable variant of a self relation', () => {
      const model = createModel({
        name: 'Category',
        scalars: { name: { type: 'string' } },
        relations: {
          parent: {
            model: 'Category',
            type: 'oneToMany',
            mappedBy: 'children',
            owner: true,
            required: false
          },
          children: {
            model: 'Category',
            type: 'oneToMany',
            mappedBy: 'parent'
          }
        }
      });

      expect(properties(model.readOneModel).parent.$ref).toBe(
        'CategorySingleNullable'
      );
      expect(properties(model.readOneModel).children.items.$ref).toBe(
        'CategorySingle'
      );
    });

    test('keeps the input models unchanged without relations', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' } }
      });

      expect(keys(model.createOneModel)).toEqual(['title']);
    });
  });

  describe('relation input validation', () => {
    let app: FastifyInstance | undefined;

    const defineModels = (input: RelationInput) => {
      createModel({
        name: 'Post',
        scalars: {
          title: { type: 'string' },
          slug: { type: 'string' },
          views: { type: 'int' },
          status: { type: 'string', required: false }
        },
        // Restricts the fields accepted by each action, so that payloads carrying
        // the fields of the other action are covered as well
        create: { omit: ['views'] },
        update: { pick: ['title', 'views'] }
      });
      createModel({
        name: 'User',
        scalars: { email: { type: 'string' } },
        relations: {
          posts: { model: 'Post', type: 'oneToMany', mappedBy: 'author', input }
        }
      });
      linkModels();
    };

    afterEach(async () => {
      await app?.close();
      app = undefined;
    });

    describe('inline writes enabled', () => {
      beforeEach(() => {
        defineModels({ type: 'all', allowCreate: true, allowUpdate: true });
      });

      test('keeps the fields of an inline update payload', async () => {
        app = await server('UserUpdate');

        const { status, body } = await validated(app, {
          email: 'ada@mail.com',
          posts: [{ id: 1, title: 'Renamed' }]
        });

        expect(status).toBe(200);
        expect(body.posts).toEqual([{ id: 1, title: 'Renamed' }]);
      });

      test('keeps the fields of an inline create payload', async () => {
        app = await server('UserCreate');

        const { status, body } = await validated(app, {
          email: 'ada@mail.com',
          posts: [{ title: 'Fresh', slug: 'fresh', status: 'Draft' }]
        });

        expect(status).toBe(200);
        expect(body.posts).toEqual([
          { title: 'Fresh', slug: 'fresh', status: 'Draft' }
        ]);
      });

      test('keeps a mixed connect, create, and update payload', async () => {
        app = await server('UserUpdate');

        const { status, body } = await validated(app, {
          posts: [
            5,
            { id: 1, title: 'Renamed' },
            { title: 'Fresh', slug: 'new' }
          ]
        });

        expect(status).toBe(200);
        expect(body.posts).toEqual([
          5,
          { id: 1, title: 'Renamed' },
          { title: 'Fresh', slug: 'new' }
        ]);
      });

      test('rejects the fields that the related model does not declare', async () => {
        app = await server('UserUpdate');

        expect(
          await rejected(app, { posts: [{ id: 1, unknownField: 'x' }] })
        ).toEqual([
          {
            field: 'posts.0.unknownField',
            rule: 'additionalProperties',
            message: 'is not allowed'
          }
        ]);
      });

      test('rejects a create field of an inline update', async () => {
        app = await server('UserUpdate');

        expect(await rejected(app, { posts: [{ id: 1, slug: 'x' }] })).toEqual([
          {
            field: 'posts.0.slug',
            rule: 'additionalProperties',
            message: 'is not allowed'
          }
        ]);
      });

      test('rejects an update field of an inline create', async () => {
        app = await server('UserUpdate');

        expect(
          await rejected(app, {
            posts: [{ title: 'Fresh', slug: 'fresh', views: 1 }]
          })
        ).toEqual([
          {
            field: 'posts.0.views',
            rule: 'additionalProperties',
            message: 'is not allowed'
          }
        ]);
      });

      test('names the missing field of an inline create', async () => {
        app = await server('UserUpdate');

        expect(await rejected(app, { posts: [{ title: 'Fresh' }] })).toEqual([
          { field: 'posts.0.slug', rule: 'required', message: 'is required' }
        ]);
      });

      test('names the invalid value of an inline update field', async () => {
        app = await server('UserUpdate');

        expect(
          await rejected(app, { posts: [{ id: 1, title: { text: 'x' } }] })
        ).toEqual([
          { field: 'posts.0.title', rule: 'type', message: 'must be string' }
        ]);
      });

      test('lists the accepted types of an invalid item', async () => {
        app = await server('UserUpdate');

        expect(await rejected(app, { posts: ['abc'] })).toEqual([
          {
            field: 'posts.0',
            rule: 'type',
            message: 'must be object or integer'
          }
        ]);
      });

      test('rejects an inline update of a parent create', async () => {
        app = await server('UserCreate');

        expect(
          await rejected(app, {
            email: 'a@b.c',
            posts: [{ id: 1, title: 'x' }]
          })
        ).toEqual([
          {
            field: 'posts.0.title',
            rule: 'additionalProperties',
            message: 'is not allowed'
          }
        ]);
      });
    });

    describe('inline writes disabled', () => {
      beforeEach(() => {
        defineModels({ type: 'all' });
      });

      test('accepts an id object and a bare id', async () => {
        app = await server('UserUpdate');

        const { status, body } = await validated(app, {
          posts: [{ id: 1 }, 2]
        });

        expect(status).toBe(200);
        expect(body.posts).toEqual([{ id: 1 }, 2]);
      });

      test('rejects the data of a relation that only connects records', async () => {
        app = await server('UserUpdate');

        expect(
          await rejected(app, { posts: [{ id: 1, title: 'Renamed' }] })
        ).toEqual([
          {
            field: 'posts.0.title',
            rule: 'additionalProperties',
            message: 'is not allowed'
          }
        ]);
      });

      test('requires the id of a relation that only connects records', async () => {
        app = await server('UserUpdate');

        expect(await rejected(app, { posts: [{ title: 'Fresh' }] })).toEqual([
          { field: 'posts.0.id', rule: 'required', message: 'is required' },
          {
            field: 'posts.0.title',
            rule: 'additionalProperties',
            message: 'is not allowed'
          }
        ]);
      });

      test('reports every invalid item of the list', async () => {
        app = await server('UserUpdate');

        expect(
          await rejected(app, { posts: [{ id: 1, title: 'x' }, 2, 'abc'] })
        ).toEqual([
          {
            field: 'posts.0.title',
            rule: 'additionalProperties',
            message: 'is not allowed'
          },
          {
            field: 'posts.2',
            rule: 'type',
            message: 'must be object or integer'
          }
        ]);
      });
    });
  });

  describe('files', () => {
    test('references the file model for a single file field', () => {
      const model = createModel({ name: 'Post', files: { image: {} } });

      expect(properties(model.filesModel).image).toHaveProperty('anyOf');
      expect(keys(model.readOneModel)).toContain('image');
    });

    test('builds an array reference for a file list', () => {
      const model = createModel({
        name: 'Post',
        files: { gallery: { array: true } }
      });

      const gallery = properties(model.filesModel).gallery;
      expect(gallery.type).toBe('array');
      expect(gallery.items.$ref).toBe('FileSingle');
    });

    test('builds binary upload and delete models', () => {
      const model = createModel({
        name: 'Post',
        files: { image: {}, gallery: { array: true } }
      });

      const upload = properties(model.fileUploadModel);
      expect(upload.image.format).toBe('binary');
      expect(upload.gallery.type).toBe('array');
      expect(upload.gallery.items.format).toBe('binary');

      const remove = properties(model.fileDeleteModel);
      expect(remove.image.type).toBe('string');
      expect(remove.gallery.type).toBe('array');
    });

    test('builds empty file models without file fields', () => {
      const model = createModel({ name: 'Post' });

      expect(keys(model.fileUploadModel)).toEqual([]);
      expect(keys(model.fileDeleteModel)).toEqual([]);
    });

    test('keeps files out of the input models', () => {
      const model = createModel({
        name: 'Post',
        scalars: { title: { type: 'string' } },
        files: { image: {} }
      });

      expect(keys(model.createOneModel)).not.toContain('image');
    });
  });

  describe('schema identifiers', () => {
    test('names the generated schemas after the model', () => {
      const model = createModel({ name: 'Post' });

      expect(schemaNode(model.readModel).$id).toBe('Post');
      expect(schemaNode(model.readOneModel).$id).toBe('PostSingle');
      expect(schemaNode(model.readManyModel).$id).toBe('PostMultiple');
      expect(schemaNode(model.relationCreateModel).$id).toBe(
        'PostRelationCreate'
      );
      expect(schemaNode(model.relationUpdateModel).$id).toBe(
        'PostRelationUpdate'
      );
      expect(schemaNode(model.virtualModel).$id).toBe('PostVirtual');
      expect(schemaNode(model.relationsModel).$id).toBe('PostRelations');
      expect(schemaNode(model.filesModel).$id).toBe('PostFiles');
      expect(schemaNode(model.fileUploadModel).$id).toBe('PostFileUpload');
      expect(schemaNode(model.fileDeleteModel).$id).toBe('PostFileDelete');
    });

    test('names the input schemas after the model when relations exist', () => {
      const model = createModel({
        name: 'Post',
        relations: { author: { model: 'User', type: 'oneToMany', owner: true } }
      });

      expect(schemaNode(model.createOneModel).$id).toBe('PostCreate');
      expect(schemaNode(model.updateOneModel).$id).toBe('PostUpdate');
      expect(schemaNode(model.replaceOneModel).$id).toBe('PostReplace');
    });

    test('requires the required relations in the replace model only', () => {
      const model = createModel({
        name: 'Post',
        relations: {
          author: { model: 'User', type: 'oneToMany', owner: true },
          editor: {
            model: 'User',
            type: 'oneToMany',
            owner: true,
            required: false
          }
        }
      });

      expect(model.replaceOneModel.required).toEqual(['author']);
      expect(model.updateOneModel.required ?? []).toEqual([]);
    });
  });
});
