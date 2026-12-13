import { Value } from 'typebox/value';
import {
  configOverrides,
  ErrorCode,
  RESOURCE_MODEL_EXTEND,
  schemaNode
} from '@appweaver/common';
import { linkModels, resetContext } from '@appweaver/testing';
import { context } from '@appweaver/core/internal';
import { createModel } from '../../factory/create-model';
import { TENANT_RELATION } from '../../tenancy/tenant-scope';

describe('create-model', () => {
  beforeEach(() => {
    resetContext();
  });

  afterAll(() => {
    resetContext();
  });

  describe('createModel', () => {
    test('leaves the omitted fields out of the output of a relation only', () => {
      createModel({
        name: 'User',
        scalars: {
          name: { type: 'string' },
          email: { type: 'string' },
          phone: { type: 'string', required: false }
        }
      });
      createModel({
        name: 'Post',
        scalars: { title: { type: 'string' } },
        relations: {
          author: {
            model: 'User',
            type: 'one',
            required: false,
            output: { type: 'always', omit: ['email', 'phone'] }
          },
          editors: {
            model: 'User',
            type: 'manyToMany',
            output: { type: 'always', omit: ['email'] }
          }
        }
      } as never);
      linkModels();
      const post = context.resource.models.get('Post')!;
      const user = context.resource.models.get('User')!;
      const postSchema = schemaNode(post.readOneModel).$defs.PostSingle;

      expect(Object.keys(postSchema.properties.author.properties)).toEqual(
        expect.arrayContaining(['id', 'name'])
      );
      expect(postSchema.properties.author.properties).not.toHaveProperty(
        'email'
      );
      expect(postSchema.properties.author.properties).not.toHaveProperty(
        'phone'
      );
      expect(schemaNode(postSchema.properties.author).nullable).toBe(true);
      expect(
        Object.keys(postSchema.properties.editors.items.properties)
      ).toEqual(expect.arrayContaining(['name', 'phone']));
      expect(
        Object.keys(postSchema.properties.editors.items.properties)
      ).not.toContain('email');
      expect(
        Object.keys(schemaNode(user.readOneModel).$defs.UserSingle.properties)
      ).toEqual(expect.arrayContaining(['email', 'phone']));
      expect(JSON.stringify(postSchema)).not.toMatch(/"target"|"parameters"/);
    });

    test('leaves the relations the read, create and update options exclude out of their schemas', () => {
      createModel({ name: 'User', scalars: { email: { type: 'string' } } });
      createModel({ name: 'Tag', scalars: { name: { type: 'string' } } });
      createModel({
        name: 'Post',
        scalars: { title: { type: 'string' }, note: { type: 'string' } },
        relations: {
          owner: {
            model: 'User',
            type: 'manyToOne',
            mappedBy: 'posts',
            required: false
          },
          tags: { model: 'Tag', type: 'manyToMany', required: false }
        },
        files: { cover: {} },
        read: { omit: ['owner', 'cover'] },
        create: { pick: ['title', 'tags'] },
        update: { omit: ['owner'] }
      });
      linkModels();
      const post = context.resource.models.get('Post')!;
      const props = (model: any) =>
        Object.keys(
          schemaNode(model).properties ??
            schemaNode(model).$defs[schemaNode(model).$ref].properties
        );

      expect(props(post.createOneModel)).toEqual(['title', 'tags']);
      expect(props(post.updateOneModel)).toEqual(
        expect.arrayContaining(['title', 'note', 'tags'])
      );
      expect(props(post.updateOneModel)).not.toContain('owner');
      expect(props(post.replaceOneModel)).not.toContain('owner');
      const single = schemaNode(post.readOneModel).$defs.PostSingle;
      expect(Object.keys(single.properties)).toEqual(
        expect.arrayContaining(['title', 'tags'])
      );
      expect(single.properties).not.toHaveProperty('owner');
      expect(single.properties).not.toHaveProperty('cover');
    });

    test('takes the spatial fields as GeoJSON, a point input as a { lat, lng } too', () => {
      const model = createModel({
        name: 'Store',
        spatial: {
          location: { type: 'point', description: 'Where it is' },
          area: { type: 'polygon', required: false },
          shape: { type: 'geometry', hidden: true }
        },
        update: { omit: ['shape'] }
      });
      const point = { type: 'Point', coordinates: [15.9, 45.8] };
      const latLng = { lat: 45.8, lng: 15.9 };

      expect(Value.Check(model.readModel.properties.location, point)).toBe(
        true
      );
      expect(Value.Check(model.readModel.properties.location, latLng)).toBe(
        false
      );
      expect(schemaNode(model.readModel.properties.location).description).toBe(
        'Where it is'
      );
      expect(schemaNode(model.readModel.properties.area).nullable).toBe(true);
      expect(schemaNode(model.readModel.properties.shape).hidden).toBe(true);

      expect(Value.Check(model.createModel.properties.location, latLng)).toBe(
        true
      );
      expect(Value.Check(model.createModel.properties.shape, latLng)).toBe(
        true
      );
      expect(model.createModel.required).toEqual(['location', 'shape']);
      expect(Object.keys(model.updateModel.properties)).toEqual([
        'location',
        'area'
      ]);
      expect(
        Value.Check(model.createModel.properties.location, {
          type: 'Point',
          coordinates: [200, 0]
        })
      ).toBe(false);
    });

    test('returns the distance of a visible spatial field, read with its field', () => {
      const model = createModel({
        name: 'Store',
        spatial: {
          location: { type: 'point' },
          area: { type: 'polygon', required: false },
          secret: { type: 'point', hidden: true },
          hideout: { type: 'geometry', hidden: true, required: false }
        },
        read: { omit: ['area'] }
      });

      const distance = model.readModel.properties.locationDistance;
      expect(Value.Check(distance, 12.5)).toBe(true);
      expect(Value.Check(distance, -1)).toBe(false);
      expect(model.readModel.required).not.toContain('locationDistance');
      expect(Object.keys(model.readModel.properties)).not.toContain(
        'secretDistance'
      );

      // The distance leaves with its field, and a hidden field has no input
      for (const schema of [model.readOneModel, model.readManyModel]) {
        expect(Object.keys(schema.properties)).toEqual(
          expect.arrayContaining(['location', 'locationDistance'])
        );
        expect(Object.keys(schema.properties)).toEqual(
          expect.not.arrayContaining([
            'area',
            'areaDistance',
            'secret',
            'hideout'
          ])
        );
      }
      expect(Object.keys(model.createOneModel.properties)).toEqual([
        'location',
        'area'
      ]);
    });

    test('picks the distance of a picked spatial field', () => {
      const model = createModel({
        name: 'Store',
        scalars: { name: { type: 'string' } },
        spatial: { location: { type: 'point' }, area: { type: 'polygon' } },
        read: { pick: ['id', 'location'] }
      });
      expect(Object.keys(model.readOneModel.properties)).toEqual([
        'id',
        'location',
        'locationDistance'
      ]);
    });

    test.each([
      [{ location: { type: 'circle' } }, "has the type 'circle'"],
      [{ name: { type: 'point' } }, "'name' is another field"],
      [
        { location: { type: 'point' }, locationGeom: { type: 'point' } },
        "'locationGeom' is another field"
      ],
      [
        { location: { type: 'point' }, locationDistance: { type: 'point' } },
        "'locationDistance' is another field"
      ],
      [{ 'bad-name': { type: 'point' } }, 'must be an identifier']
    ])('rejects the spatial fields %j', (geo, message) => {
      expect(() =>
        createModel({
          name: 'Store',
          scalars: { name: { type: 'string' } },
          spatial: geo as any
        })
      ).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining(message)
        })
      );
    });

    test('rejects a scalar of an unknown type, naming it', () => {
      expect(() =>
        createModel({
          name: 'Employee',
          scalars: { salary: { type: 'integer' as never } }
        })
      ).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining(
            "Scalar 'Employee.salary' has the unknown type 'integer'"
          )
        })
      );
    });

    test('leaves a hidden nullable json scalar out of the inputs and outputs', () => {
      const model = createModel({
        name: 'Post',
        scalars: {
          title: { type: 'string' },
          meta: { type: 'json', required: false, hidden: true }
        }
      });

      for (const schema of [
        model.readOneModel,
        model.readManyModel,
        model.createOneModel,
        model.updateOneModel
      ]) {
        expect(Object.keys(schema.properties)).not.toContain('meta');
      }
    });

    test('builds the series values of a model, each optional and nullable', () => {
      const model = createModel({
        name: 'Sensor',
        series: {
          temperature: { type: 'float', minimum: -50, maximum: 150 },
          errors: { type: 'int' },
          online: { type: 'boolean' }
        }
      });

      expect(Object.keys(model.seriesModel.properties)).toEqual([
        'temperature',
        'errors',
        'online'
      ]);
      // A null is accepted by the `nullable` keyword of the request validation
      expect(schemaNode(model.seriesModel.properties.errors).nullable).toBe(
        true
      );
      expect(
        Value.Check(model.seriesModel, { temperature: 20.5, errors: 2 })
      ).toBe(true);
      expect(Value.Check(model.seriesModel, {})).toBe(true);
      expect(Value.Check(model.seriesModel, { temperature: 200 })).toBe(false);
      expect(Value.Check(model.seriesModel, { errors: 1.5 })).toBe(false);
      expect(Value.Check(model.seriesModel, { online: 1 })).toBe(false);
    });

    test('builds no series values without series fields', () => {
      const model = createModel({ name: 'Post' });

      expect(model.seriesModel.properties).toEqual({});
    });

    test.each([
      [{ time: { type: 'float' } }],
      [{ resourceId: { type: 'int' } }],
      [{ 'bad-name': { type: 'int' } }],
      [{ label: { type: 'string' } }]
    ])('rejects the series fields %j', (series) => {
      expect(() =>
        createModel({ name: 'Sensor', series: series as any })
      ).toThrow(
        expect.objectContaining({ code: ErrorCode.ConfigurationInvalid })
      );
    });

    test.each([
      [{ retention: 'yearly' }],
      [{ chunkInterval: '1.5s' }],
      [{ compressAfter: '0d' }],
      [{ ingest: 'batch' }]
    ])('rejects the series options %j', (seriesOptions) => {
      expect(() =>
        createModel({
          name: 'Sensor',
          series: { errors: { type: 'int' } },
          seriesOptions: seriesOptions as any
        })
      ).toThrow(
        expect.objectContaining({ code: ErrorCode.ConfigurationInvalid })
      );
    });

    test.each([
      [{ maxCount: -1 }],
      [{ maxCount: 1.5 }],
      [{ maxAge: 'a week' }]
    ])('rejects the file versions %j', (versions) => {
      expect(() =>
        createModel({
          name: 'Document',
          files: { content: { versions: versions as any } }
        })
      ).toThrow(
        expect.objectContaining({ code: ErrorCode.ConfigurationInvalid })
      );
    });

    test('rejects a purgeAfter of the soft delete that is not a duration', () => {
      expect(() =>
        createModel({ name: 'Note', softDelete: { purgeAfter: 'a month' } })
      ).toThrow("has the purgeAfter 'a month', not a duration");
      expect(() =>
        createModel({ name: 'Memo', softDelete: { purgeAfter: '30d' } })
      ).not.toThrow();
    });

    test('builds the version delete input of the fields keeping versions', () => {
      const model = createModel({
        name: 'Document',
        files: {
          content: { versions: { maxCount: 0, maxAge: '30d' } },
          preview: { versions: false }
        }
      });

      expect(schemaNode(model.fileVersionDeleteModel).$id).toBe(
        'DocumentFileVersionDelete'
      );
      expect(Object.keys(model.fileVersionDeleteModel.properties)).toEqual([
        'content'
      ]);
    });

    test('accepts the series options of whole durations', () => {
      expect(() =>
        createModel({
          name: 'Sensor',
          series: { errors: { type: 'int' } },
          seriesOptions: {
            retention: '400d',
            chunkInterval: '1d',
            compressAfter: '12h',
            ingest: 'queue'
          }
        })
      ).not.toThrow();
    });
  });

  describe('tenant', () => {
    const readProperties = (model: any, name: string) =>
      Object.keys(schemaNode(model.readOneModel).$defs[name].properties);

    beforeEach(() => {
      configOverrides.TENANCY_ENABLED = true;
      createModel({
        name: 'Tenant',
        id: { type: 'string', generator: 'uuid()' },
        scalars: { name: { type: 'string' } }
      });
    });

    afterEach(() => {
      delete configOverrides.TENANCY_ENABLED;
    });

    test('gives a model belonging to a tenant the relation and the id of its tenant', () => {
      const post = createModel({
        name: 'Post',
        tenant: true,
        scalars: { title: { type: 'string' } },
        views: {
          public: { read: { omit: ['title'] } },
          bare: { read: { audit: false } }
        }
      });
      linkModels();

      expect(post.config.relations?.tenant).toBe(TENANT_RELATION);
      // Read with the record, in the type of the id of the tenant, and never written
      expect(
        schemaNode(post.readOneModel).$defs.PostSingle.properties.tenantId
      ).toMatchObject({ type: 'string', nullable: true });
      expect(readProperties(post, 'PostPublicSingle')).toContain('tenantId');
      expect(readProperties(post, 'PostBareSingle')).not.toContain('tenantId');
      for (const name of ['PostCreate', 'PostUpdate']) {
        expect(
          Object.keys(schemaNode(post.createOneModel).$defs[name].properties)
        ).toEqual(['title']);
      }
    });

    test('keeps the tenant relation a model declares', () => {
      const tenant = {
        model: 'Tenant',
        type: 'manyToOne',
        onDelete: 'cascade'
      } as const;
      const post = createModel({
        name: 'Post',
        tenant: true,
        relations: { tenant }
      });

      expect(post.config.relations?.tenant).toMatchObject({
        onDelete: 'cascade',
        owner: true
      });
    });

    test('leaves the other models and the model of the tenants as they are', () => {
      const country = createModel({ name: 'Country', tenant: false });
      const plain = createModel({ name: 'Plain' });
      const tenant = createModel(
        { name: 'Tenant', tenant: true },
        { override: true }
      );
      linkModels();

      for (const model of [country, plain, tenant]) {
        expect(model.config.relations?.tenant).toBeUndefined();
        expect(readProperties(model, `${model.name}Single`)).not.toContain(
          'tenantId'
        );
      }
    });

    test('follows an extension marking the model, or marking it otherwise', () => {
      const post = createModel({ name: 'Post' });
      const own = { model: 'Tenant', type: 'oneToMany', owner: true } as const;
      const note = createModel({
        name: 'Note',
        tenant: true,
        relations: { tenant: own }
      });

      post[RESOURCE_MODEL_EXTEND]!((base) => ({ ...base, tenant: true }));
      expect(post.config.relations?.tenant).toBe(TENANT_RELATION);

      post[RESOURCE_MODEL_EXTEND]!((base) => ({ ...base, tenant: false }));
      expect(post.config.relations).toEqual({});

      // The relation the model declares is its own
      note[RESOURCE_MODEL_EXTEND]!((base) => ({ ...base, tenant: false }));
      expect(note.config.relations?.tenant).toBe(own);
    });

    test('ignores the mark while the tenancy is off', () => {
      configOverrides.TENANCY_ENABLED = false;
      const post = createModel({ name: 'Post', tenant: true });
      linkModels();

      expect(post.config.relations).toBeUndefined();
      expect(readProperties(post, 'PostSingle')).not.toContain('tenantId');
    });
  });

  describe('update operations', () => {
    const post = (
      operations: Record<string, any>,
      update: Record<string, any> = {}
    ) =>
      createModel({
        name: 'Post',
        scalars: {
          title: { type: 'string' },
          viewCount: { type: 'int', default: 0 },
          score: { type: 'float', required: false },
          likes: { type: 'int', default: 0 }
        },
        update: { ...update, operations }
      } as any);

    test('accepts an increment or a decrement of a numeric field', () => {
      const model = post({
        viewCount: ['increment'],
        score: ['set', 'increment', 'decrement']
      });

      expect(
        Value.Check(model.updateModel, { viewCount: { increment: 1 } })
      ).toBe(true);
      expect(Value.Check(model.updateModel, { viewCount: 3 })).toBe(false);
      expect(
        Value.Check(model.updateModel, { viewCount: { decrement: 1 } })
      ).toBe(false);
      expect(
        Value.Check(model.updateModel, { viewCount: { increment: 0 } })
      ).toBe(false);
      expect(
        Value.Check(model.updateModel, { viewCount: { increment: 1.5 } })
      ).toBe(false);
      expect(
        Value.Check(model.updateModel, {
          viewCount: { increment: 1, decrement: 1 }
        })
      ).toBe(false);
      expect(Value.Check(model.updateModel, { score: 2.5 })).toBe(true);
      expect(
        Value.Check(model.updateModel, { score: { increment: 0.5 } })
      ).toBe(true);
      expect(
        Value.Check(model.updateModel, { score: { decrement: 0.5 } })
      ).toBe(true);
      expect(Value.Check(model.updateModel, { likes: 2 })).toBe(true);
      expect(Value.Check(model.updateModel, { likes: { increment: 1 } })).toBe(
        false
      );
      expect(Value.Check(model.updateModel, {})).toBe(true);
    });

    test('bounds the amount by the range of the field or its type', () => {
      const model = createModel({
        name: 'Post',
        scalars: {
          viewCount: { type: 'int', default: 0 },
          rank: { type: 'int', minimum: 0, maximum: 10, default: 0 },
          total: { type: 'bigInt', default: 0 },
          score: { type: 'float', default: 0 }
        },
        update: {
          operations: {
            viewCount: ['increment'],
            rank: ['increment'],
            total: ['increment'],
            score: ['increment']
          }
        }
      } as any);
      const check = (data: any) => Value.Check(model.updateModel, data);

      expect(check({ viewCount: { increment: 2147483647 } })).toBe(true);
      expect(check({ viewCount: { increment: 2147483648 } })).toBe(false);
      expect(check({ rank: { increment: 10 } })).toBe(true);
      expect(check({ rank: { increment: 11 } })).toBe(false);
      expect(check({ total: { increment: Number.MAX_SAFE_INTEGER } })).toBe(
        true
      );
      expect(check({ total: { increment: 2 ** 60 } })).toBe(false);
      expect(check({ score: { increment: 1e300 } })).toBe(true);
      expect(check({ score: { increment: Infinity } })).toBe(false);
    });

    test('leaves a field without set out of a replacement', () => {
      const model = post({
        viewCount: ['increment'],
        score: ['set', 'increment']
      });

      expect(model.replaceOneModel.properties.viewCount).toBeUndefined();
      expect(model.replaceOneModel.properties.score).toBeDefined();
      expect(model.replaceOneModel.properties.likes).toBeDefined();
    });

    test('rejects the operations of a field that is not a numeric scalar of the update input', () => {
      const invalid = (
        operations: Record<string, any>,
        update?: Record<string, any>
      ) => {
        resetContext();
        return () => post(operations, update);
      };

      for (const run of [
        invalid({ title: ['increment'] }),
        invalid({ missing: ['increment'] }),
        invalid({ viewCount: [] }),
        invalid({ viewCount: ['multiply'] }),
        invalid({ viewCount: ['increment'] }, { omit: ['viewCount'] }),
        invalid({ viewCount: ['increment'] }, { pick: ['title'] })
      ]) {
        expect(run).toThrow(
          expect.objectContaining({ code: ErrorCode.ConfigurationInvalid })
        );
      }
    });
  });
});
