import { Type } from 'typebox';
import {
  linkSchemas,
  softDeletePurgeAfter,
  countFieldName,
  defaultScalarValue,
  extractResourceName,
  hasSoftDelete,
  extractSchemaProperties,
  isCountField,
  isResourceAuthModel,
  isResourceAuthService,
  isResourceModel,
  isResourcePolicy,
  isResourceRoutes,
  isResourceService,
  referencingRelations,
  resourceModelProps,
  softDeleteCascadeErrors
} from '../../utils/resource-util';
import { AnyJson, Nullable } from '../../utils/schema-util';
import {
  RESOURCE_AUTH,
  RESOURCE_MODEL_TYPE,
  RESOURCE_NAME,
  RESOURCE_POLICY_TYPE,
  RESOURCE_ROUTES_TYPE,
  RESOURCE_SERVICE_TYPE,
  RESOURCE_TYPE
} from '../../constants';
import { ResourceModel, ResourceModelConfig } from '../../types';

describe('resource-util', () => {
  describe('linkSchemas', () => {
    const { Type } = jest.requireActual('typebox');

    test('links every schema to the definitions of all, keeping the references', () => {
      const linked = linkSchemas({
        A: Type.Object({ id: Type.Integer(), b: Type.Ref('B') }),
        B: Type.Object({ a: Type.Optional(Type.Ref('A')) })
      });

      expect(linked.A.$ref).toBe('A');
      expect(linked.B.$ref).toBe('B');
      expect(linked.A.$defs).toBe(linked.B.$defs);
      expect(linked.A.$defs.A.$id).toBe('A');
      expect(linked.A.$defs.A.properties.b).toEqual({ $ref: 'B' });
      expect(linked.A.$defs.B.properties.a).toEqual({ $ref: 'A' });
    });

    test('evaluates the Omit, Pick, Partial and Required of a reference', () => {
      const linked = linkSchemas({
        A: Type.Object({
          id: Type.Integer(),
          secret: Type.String(),
          other: Type.Ref('B')
        }),
        B: Type.Object({
          omitted: Type.Optional(Type.Omit(Type.Ref('A'), ['secret'])),
          picked: Type.Array(Type.Pick(Type.Ref('A'), ['id'])),
          partial: Type.Partial(Type.Ref('A')),
          required: Type.Required(Type.Ref('A'))
        })
      });
      const { omitted, picked, partial, required } =
        linked.B.$defs.B.properties;

      expect(omitted.properties).toEqual({
        id: { type: 'integer' },
        other: { $ref: 'B' }
      });
      expect(omitted.required).toEqual(['id', 'other']);
      expect(omitted.$id).toBeUndefined();
      expect(Object.keys(picked.items.properties)).toEqual(['id']);
      expect(partial.required).toBeUndefined();
      expect(required.required).toEqual(['id', 'secret', 'other']);
      expect(JSON.stringify(linked)).not.toMatch(/deferred/);
    });

    test('derives a definition for an action over a reference being evaluated', () => {
      const linked = linkSchemas({
        UserSingle: Type.Object({
          id: Type.Integer(),
          password: Type.String(),
          manager: Type.Optional(
            Type.Omit(Type.Ref('UserSingle'), ['password'])
          ),
          team: Type.Ref('TeamSingle')
        }),
        TeamSingle: Type.Object({
          name: Type.String(),
          lead: Type.Omit(Type.Ref('UserSingle'), ['password'])
        })
      });
      const { $defs } = linked.UserSingle;

      expect($defs.UserSingle.properties.manager).toEqual({
        $ref: 'UserSingleOmitPassword'
      });
      // Evaluated after UserSingle, inline
      expect(Object.keys($defs.TeamSingle.properties.lead.properties)).toEqual([
        'id',
        'manager',
        'team'
      ]);
      expect($defs.UserSingleOmitPassword).toMatchObject({
        $id: 'UserSingleOmitPassword',
        type: 'object',
        required: ['id', 'team']
      });
      expect(Object.keys($defs.UserSingleOmitPassword.properties)).toEqual([
        'id',
        'manager',
        'team'
      ]);
      expect(linked.UserSingleOmitPassword).toBeUndefined();
      expect(JSON.stringify(linked)).not.toMatch(/deferred/);
    });

    test('names apart the derived definitions of different actions', () => {
      const { $defs } = linkSchemas({
        A: Type.Object({
          x: Type.String(),
          self: Type.Omit(Type.Ref('A'), ['x']),
          other: Type.Omit(Type.Ref('A'), ['x'], { description: 'other' })
        }),
        AOmitX: Type.Object({ y: Type.String() })
      }).A;

      expect($defs.A.properties.self).toEqual({ $ref: 'AOmitX2' });
      expect($defs.A.properties.other).toEqual({ $ref: 'AOmitX3' });
      expect($defs.AOmitX3.description).toBe('other');
    });

    test('fails on an action it cannot evaluate', () => {
      expect(() =>
        linkSchemas({
          A: Type.Object({ a: Type.Omit(Type.Ref('Missing'), ['x']) })
        })
      ).toThrow('Cannot evaluate a reference to Missing, which is not linked');
      expect(() =>
        linkSchemas({
          A: Type.Object({ id: Type.Integer() }),
          B: Type.Object({ a: Type.KeyOf(Type.Ref('A')) })
        })
      ).toThrow('Cannot evaluate KeyOf');
    });
  });

  describe('resourceModelProps', () => {
    test('maps the model suffixes to the resource model properties', () => {
      expect(resourceModelProps['']).toBe('readModel');
      expect(resourceModelProps['Single']).toBe('readOneModel');
      expect(resourceModelProps['Multiple']).toBe('readManyModel');
      expect(resourceModelProps['Create']).toBe('createOneModel');
      expect(resourceModelProps['Update']).toBe('updateOneModel');
      expect(resourceModelProps['RelationCreate']).toBe('relationCreateModel');
      expect(resourceModelProps['RelationUpdate']).toBe('relationUpdateModel');
      expect(resourceModelProps['FileUpload']).toBe('fileUploadModel');
    });
  });

  describe('extractResourceName', () => {
    test('returns undefined without a schema', () => {
      expect(extractResourceName()).toBeUndefined();
      expect(extractResourceName(undefined)).toBeUndefined();
    });

    test('reads the resource name from an object schema', () => {
      const schema = Type.Object(
        { id: Type.String() },
        {
          [RESOURCE_NAME]: 'user'
        }
      );
      expect(extractResourceName(schema)).toBe('user');
    });

    test('reads the resource name from the items of an array schema', () => {
      const item = Type.Object(
        { id: Type.String() },
        {
          [RESOURCE_NAME]: 'post'
        }
      );
      expect(extractResourceName(Type.Array(item))).toBe('post');
    });

    test('returns undefined when the schema has no resource name', () => {
      expect(
        extractResourceName(Type.Object({ id: Type.String() }))
      ).toBeUndefined();
      expect(
        extractResourceName(Type.Array(Type.Object({ id: Type.String() })))
      ).toBeUndefined();
    });
  });

  describe('extractSchemaProperties', () => {
    const schema = Type.Object({
      id: Type.String(),
      title: Type.String({ maxLength: 100 })
    });

    test('returns undefined without a schema', () => {
      expect(extractSchemaProperties()).toBeUndefined();
    });

    test('returns all the properties when no key is given', () => {
      const properties = extractSchemaProperties(schema) as any;
      expect(Object.keys(properties)).toEqual(['id', 'title']);
    });

    test('returns a single property by key', () => {
      const field = extractSchemaProperties(schema, 'title') as any;
      expect(field.type).toBe('string');
      expect(field.maxLength).toBe(100);
    });

    test('returns undefined for an unknown key', () => {
      expect(extractSchemaProperties(schema, 'missing')).toBeUndefined();
    });

    test('resolves the properties behind a $ref', () => {
      const refSchema = {
        $ref: 'User',
        $defs: {
          User: { properties: { id: { type: 'string' } } }
        }
      } as any;
      expect(extractSchemaProperties(refSchema)).toEqual({
        id: { type: 'string' }
      });
      expect(extractSchemaProperties(refSchema, 'id')).toEqual({
        type: 'string'
      });
    });

    test('resolves a referenced definition inside anyOf', () => {
      const anyOfSchema = {
        properties: {
          author: { anyOf: [{ $ref: 'User' }, { type: 'null' }] }
        },
        $defs: {
          User: { type: 'object', properties: { id: { type: 'string' } } }
        }
      } as any;
      expect(extractSchemaProperties(anyOfSchema, 'author')).toEqual(
        anyOfSchema.$defs.User
      );
    });

    test('resolves a definition referenced directly by a field', () => {
      const refFieldSchema = {
        properties: { author: { $ref: 'UserSingle' } },
        $defs: {
          UserSingle: {
            type: 'object',
            properties: { id: { type: 'string' } },
            [RESOURCE_NAME]: 'User'
          }
        }
      } as any;

      const field = extractSchemaProperties(refFieldSchema, 'author');

      expect(field).toEqual(refFieldSchema.$defs.UserSingle);
      expect(extractResourceName(field)).toBe('User');
    });

    test('resolves the item definition of an array field, keeping the array type', () => {
      const arrayFieldSchema = {
        properties: {
          tags: { type: 'array', items: { $ref: 'TagSingle' }, minItems: 1 }
        },
        $defs: {
          TagSingle: {
            type: 'object',
            properties: { id: { type: 'string' } },
            [RESOURCE_NAME]: 'Tag'
          }
        }
      } as any;

      const field = extractSchemaProperties(arrayFieldSchema, 'tags') as any;

      expect(field.type).toBe('array');
      expect(field.minItems).toBe(1);
      expect(field.items).toEqual(arrayFieldSchema.$defs.TagSingle);
      expect(extractResourceName(field)).toBe('Tag');
    });

    test('resolves a field reference behind a root level $ref', () => {
      const rootRefSchema = {
        $ref: 'PostRelations',
        $defs: {
          PostRelations: { properties: { author: { $ref: 'UserSingle' } } },
          UserSingle: { type: 'object', [RESOURCE_NAME]: 'User' }
        }
      } as any;

      expect(extractSchemaProperties(rootRefSchema, 'author')).toEqual(
        rootRefSchema.$defs.UserSingle
      );
    });

    test('returns the raw field when its reference cannot be resolved', () => {
      const unresolvedSchema = {
        properties: {
          author: { $ref: 'UserSingle' },
          tags: { type: 'array', items: { $ref: 'TagSingle' } }
        }
      } as any;

      expect(extractSchemaProperties(unresolvedSchema, 'author')).toEqual({
        $ref: 'UserSingle'
      });
      expect(extractSchemaProperties(unresolvedSchema, 'tags')).toEqual({
        type: 'array',
        items: { $ref: 'TagSingle' }
      });
    });

    test('returns a union without a reference as it is, i.e. a nullable JSON field', () => {
      const anyOfSchema = {
        properties: {
          author: { anyOf: [{ type: 'string' }] },
          metadata: Nullable(AnyJson())
        }
      } as any;
      expect(extractSchemaProperties(anyOfSchema, 'author')).toEqual({
        anyOf: [{ type: 'string' }]
      });
      expect(extractSchemaProperties(anyOfSchema, 'metadata')).toBe(
        anyOfSchema.properties.metadata
      );
    });
  });

  describe('countFieldName / isCountField', () => {
    test('appends the Count suffix', () => {
      expect(countFieldName('comments')).toBe('commentsCount');
    });

    test('detects a count field name', () => {
      expect(isCountField(countFieldName('comments'))).toBe(true);
      expect(isCountField('commentsCount')).toBe(true);
    });

    test('rejects names without the Count suffix', () => {
      expect(isCountField('comments')).toBe(false);
      expect(isCountField('countComments')).toBe(false);
      expect(isCountField('commentscount')).toBe(false);
    });
  });

  describe('resource type guards', () => {
    const model = { [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE };
    const authModel = {
      [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE,
      [RESOURCE_AUTH]: true
    };
    const routes = { [RESOURCE_TYPE]: RESOURCE_ROUTES_TYPE };
    const policy = { [RESOURCE_TYPE]: RESOURCE_POLICY_TYPE };
    const service = { [RESOURCE_TYPE]: RESOURCE_SERVICE_TYPE };

    class ServiceClass {
      static [RESOURCE_TYPE] = RESOURCE_SERVICE_TYPE;
    }

    class AuthServiceClass {
      static [RESOURCE_TYPE] = RESOURCE_SERVICE_TYPE;
      static [RESOURCE_AUTH] = true;
    }

    test('isResourceModel', () => {
      expect(isResourceModel(model)).toBe(true);
      expect(isResourceModel(authModel)).toBe(true);
      expect(isResourceModel(routes)).toBe(false);
      expect(isResourceModel({})).toBe(false);
      expect(isResourceModel('model')).toBe(false);
    });

    test('isResourceAuthModel', () => {
      expect(isResourceAuthModel(authModel)).toBe(true);
      expect(isResourceAuthModel(model)).toBeFalsy();
      expect(isResourceAuthModel(routes)).toBe(false);
    });

    test('isResourceService accepts objects and constructors', () => {
      expect(isResourceService(service)).toBe(true);
      expect(isResourceService(ServiceClass)).toBe(true);
      expect(isResourceService(model)).toBe(false);
      expect(isResourceService(() => undefined)).toBe(false);
    });

    test('isResourceAuthService', () => {
      expect(isResourceAuthService(AuthServiceClass)).toBe(true);
      expect(isResourceAuthService(ServiceClass)).toBeFalsy();
      expect(isResourceAuthService(model)).toBe(false);
    });

    test('isResourceRoutes', () => {
      expect(isResourceRoutes(routes)).toBe(true);
      expect(isResourceRoutes(model)).toBe(false);
    });

    test('isResourcePolicy', () => {
      expect(isResourcePolicy(policy)).toBe(true);
      expect(isResourcePolicy(routes)).toBe(false);
    });

    test('rejects null and arrays without throwing', () => {
      for (const value of [null, undefined, [], [model]]) {
        expect(isResourceModel(value)).toBe(false);
        expect(isResourceAuthModel(value)).toBe(false);
        expect(isResourceService(value)).toBe(false);
        expect(isResourceAuthService(value)).toBe(false);
        expect(isResourceRoutes(value)).toBe(false);
        expect(isResourcePolicy(value)).toBe(false);
      }
    });
  });

  describe('defaultScalarValue', () => {
    test('returns an empty array for array fields regardless of the type', () => {
      expect(defaultScalarValue({ type: 'string', array: true })).toEqual([]);
      expect(defaultScalarValue({ type: 'int', array: true })).toEqual([]);
    });

    test('returns an empty string for string fields', () => {
      expect(defaultScalarValue({ type: 'string' })).toBe('');
    });

    test('returns zero for numeric fields', () => {
      expect(defaultScalarValue({ type: 'int' })).toBe(0);
      expect(defaultScalarValue({ type: 'bigInt' })).toBe(0);
      expect(defaultScalarValue({ type: 'float' })).toBe(0);
    });

    test('returns false for boolean fields', () => {
      expect(defaultScalarValue({ type: 'boolean' })).toBe(false);
    });

    test('returns a date for dateTime fields', () => {
      expect(defaultScalarValue({ type: 'dateTime' })).toBeInstanceOf(Date);
    });

    test('returns an empty object for json fields', () => {
      expect(defaultScalarValue({ type: 'json' })).toEqual({});
    });

    test('returns the first value for enum fields', () => {
      expect(
        defaultScalarValue({
          type: 'enum',
          values: ['draft', 'published']
        })
      ).toBe('draft');
    });

    test('returns an empty string for an enum without values', () => {
      expect(defaultScalarValue({ type: 'enum', values: [] })).toBe('');
    });

    test('returns undefined for an unknown type', () => {
      expect(defaultScalarValue({ type: 'unknown' } as any)).toBeUndefined();
    });
  });

  describe('hasSoftDelete', () => {
    test('detects a model with soft delete enabled', () => {
      expect(hasSoftDelete({ softDelete: true })).toBe(true);
      expect(hasSoftDelete({ softDelete: { purgeAfter: '30d' } })).toBe(true);
    });

    test('returns false for a model without soft delete', () => {
      expect(hasSoftDelete({})).toBe(false);
      expect(hasSoftDelete({ softDelete: false })).toBe(false);
      expect(hasSoftDelete(undefined)).toBe(false);
    });
  });

  describe('softDeletePurgeAfter', () => {
    test('reads the purgeAfter of the soft delete in milliseconds', () => {
      expect(softDeletePurgeAfter({ softDelete: { purgeAfter: '1d' } })).toBe(
        86_400_000
      );
      expect(softDeletePurgeAfter({ softDelete: { purgeAfter: 500 } })).toBe(
        500
      );
      expect(softDeletePurgeAfter({ softDelete: true })).toBeUndefined();
      expect(softDeletePurgeAfter({ softDelete: {} })).toBeUndefined();
      expect(softDeletePurgeAfter(undefined)).toBeUndefined();
    });
  });

  describe('referencingRelations', () => {
    const models = (
      configs: ResourceModelConfig[]
    ): Record<string, ResourceModel> =>
      Object.fromEntries(
        configs.map((config) => [
          config.name,
          { name: config.name, config } as unknown as ResourceModel
        ])
      );

    test('lists the owning relations referencing the model', () => {
      const result = referencingRelations(
        models([
          { name: 'Post' },
          {
            name: 'Comment',
            relations: {
              post: {
                model: 'Post',
                type: 'oneToMany',
                owner: true,
                onDelete: 'cascade'
              }
            }
          }
        ]),
        'Post'
      );

      expect(result).toEqual([
        {
          modelName: 'Comment',
          field: 'post',
          foreignKey: 'postId',
          onDelete: 'cascade'
        }
      ]);
    });

    test('resolves the database default of an omitted onDelete', () => {
      const result = referencingRelations(
        models([
          { name: 'Post' },
          {
            name: 'Review',
            relations: {
              post: { model: 'Post', type: 'oneToMany', owner: true },
              draft: {
                model: 'Post',
                type: 'oneToOne',
                owner: true,
                required: false
              }
            }
          }
        ]),
        'Post'
      );

      expect(result.map((relation) => relation.onDelete)).toEqual([
        'restrict',
        'setNull'
      ]);
    });

    test('skips the inverse, many to many and unrelated relations', () => {
      const result = referencingRelations(
        models([
          {
            name: 'Post',
            relations: {
              comments: { model: 'Comment', type: 'oneToMany' },
              tags: { model: 'Tag', type: 'manyToMany' }
            }
          },
          {
            name: 'Tag',
            relations: { posts: { model: 'Post', type: 'manyToMany' } }
          },
          {
            name: 'Comment',
            relations: {
              author: { model: 'User', type: 'oneToMany', owner: true }
            }
          }
        ]),
        'Post'
      );

      expect(result).toEqual([]);
    });

    test('skips the models without a generated schema', () => {
      const result = referencingRelations(
        models([
          { name: 'Post' },
          {
            name: 'Comment',
            generateSchema: false,
            relations: {
              post: { model: 'Post', type: 'oneToMany', owner: true }
            }
          }
        ]),
        'Post'
      );

      expect(result).toEqual([]);
    });
  });

  describe('softDeleteCascadeErrors', () => {
    const models = (
      commentConfig: Partial<ResourceModelConfig>,
      postConfig: Partial<ResourceModelConfig> = { softDelete: true }
    ): Record<string, ResourceModel> => ({
      Post: {
        name: 'Post',
        config: { name: 'Post', ...postConfig }
      } as unknown as ResourceModel,
      Comment: {
        name: 'Comment',
        config: {
          name: 'Comment',
          relations: {
            post: {
              model: 'Post',
              type: 'oneToMany',
              owner: true,
              onDelete: 'cascade'
            }
          },
          ...commentConfig
        }
      } as unknown as ResourceModel
    });

    test('reports a cascade into a model without soft delete', () => {
      expect(softDeleteCascadeErrors(models({}))).toEqual([
        expect.stringContaining(
          "Model 'Comment' must enable 'softDelete', since its relation 'Comment.post' cascades"
        )
      ]);
    });

    test('accepts a cascade into a soft deleted model', () => {
      expect(softDeleteCascadeErrors(models({ softDelete: true }))).toEqual([]);
    });

    test('accepts a cascade from a model without soft delete', () => {
      expect(softDeleteCascadeErrors(models({}, {}))).toEqual([]);
    });

    test('accepts the relations that do not cascade', () => {
      const errors = softDeleteCascadeErrors(
        models({
          relations: {
            post: {
              model: 'Post',
              type: 'oneToMany',
              owner: true,
              required: false,
              onDelete: 'setNull'
            }
          }
        })
      );

      expect(errors).toEqual([]);
    });
  });
});
