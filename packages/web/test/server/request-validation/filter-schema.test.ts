// The schemas of @appweaver/data, validated by the request validation of the server
import Fastify, { FastifyInstance } from 'fastify';
import { context } from '@appweaver/core/internal';
import {
  createModel,
  buildQueryFilterSchema,
  GEO_CONDITION_SCHEMA_NAME,
  SpatialConditionSchema,
  QUERY_CONDITION_SCHEMA_NAME,
  QueryConditionSchema,
  queryFilterName,
  relationQueryFilterName
} from '@appweaver/data';
import { resetContext } from '@appweaver/testing';
import { requestValidation } from '../../../server/request-validation';

/**
 * Builds a server validating a request body against a model's query filter
 * schema with the same options the application server uses, which reject
 * every property the matched schema does not declare.
 */
async function server(schemaName: string): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    ...requestValidation()
  });

  app.addSchema({
    ...QueryConditionSchema,
    $id: QUERY_CONDITION_SCHEMA_NAME
  });
  app.addSchema({ ...SpatialConditionSchema, $id: GEO_CONDITION_SCHEMA_NAME });
  for (const model of context.resource.models.values()) {
    app.addSchema({
      ...buildQueryFilterSchema(model),
      $id: queryFilterName(model.name)
    });
    for (const [field, relation] of Object.entries(
      model.config.relations ?? {}
    )) {
      const omit = relation.output?.omit;
      if (omit?.length) {
        const name = relationQueryFilterName(model.name, field);
        const related = context.resource.models.get(relation.model)!;
        app.addSchema({
          ...buildQueryFilterSchema(related, { name, omit }),
          $id: name
        });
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

describe('filter schema', () => {
  let app: FastifyInstance | undefined;

  beforeEach(async () => {
    resetContext();

    createModel({
      name: 'User',
      scalars: {
        firstName: { type: 'string' },
        lastName: { type: 'string' },
        password: { type: 'string', hidden: true },
        loginAt: { type: 'dateTime', required: false }
      }
    });
    createModel({
      name: 'Tag',
      scalars: { name: { type: 'string' } }
    });
    createModel({
      name: 'Post',
      scalars: {
        title: { type: 'string' },
        views: { type: 'int' },
        enabled: { type: 'boolean' },
        keywords: { type: 'string', array: true },
        meta: { type: 'json' }
      },
      relations: {
        author: { model: 'User', type: 'oneToMany', owner: true },
        tags: { model: 'Tag', type: 'manyToMany' },
        // A public shape of the user, without the last name
        reviewer: {
          model: 'User',
          type: 'oneToMany',
          owner: true,
          output: { type: 'always', omit: ['lastName'] }
        }
      }
    });

    app = await server(queryFilterName('Post'));
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  afterAll(() => {
    resetContext();
  });

  test('keeps declared fields with plain values without coercing them', async () => {
    const { status, body } = await validated(app!, {
      title: 'First',
      views: 10,
      enabled: true,
      keywords: ['news', 'tech']
    });

    expect(status).toBe(200);
    expect(body).toEqual({
      title: 'First',
      views: 10,
      enabled: true,
      keywords: ['news', 'tech']
    });
  });

  test('keeps the id and audit fields', async () => {
    const { status, body } = await validated(app!, {
      id: 5,
      createdAt: '2026-01-01T00:00:00.000Z',
      createdById: 1
    });

    expect(status).toBe(200);
    expect(body).toEqual({
      id: 5,
      createdAt: '2026-01-01T00:00:00.000Z',
      createdById: 1
    });
  });

  test('rejects unknown fields', async () => {
    const { status, body } = await validated(app!, {
      title: 'First',
      unknownField: 'value'
    });

    expect(status).toBe(400);
    expect(body.message).toBe('body must NOT have additional properties');
  });

  test('rejects hidden fields', async () => {
    const { status } = await validated(app!, {
      title: 'First',
      secretField: 'x'
    });

    expect(status).toBe(400);
  });

  test('rejects hidden fields of a nested relation filter', async () => {
    const { status, body } = await validated(app!, {
      author: { firstName: 'Ada', password: { _exists: true } }
    });

    expect(status).toBe(400);
    expect(body.message).toBe(
      'body/author must NOT have additional properties'
    );
  });

  test('rejects the fields a relation omits from its output', async () => {
    const omitted = await validated(app!, {
      reviewer: { lastName: { _like: 'A%' } }
    });
    const nested = await validated(app!, {
      reviewer: { _or: [{ firstName: 'Ada' }, { lastName: 'Lovelace' }] }
    });
    const kept = await validated(app!, {
      reviewer: { firstName: 'Ada' },
      author: { lastName: 'Lovelace' }
    });

    expect(omitted.status).toBe(400);
    expect(omitted.body.message).toBe(
      'body/reviewer must NOT have additional properties'
    );
    expect(nested.status).toBe(400);
    expect(kept.status).toBe(200);
    expect(kept.body).toEqual({
      reviewer: { firstName: 'Ada' },
      author: { lastName: 'Lovelace' }
    });
  });

  test('keeps operator conditions', async () => {
    const { status, body } = await validated(app!, {
      title: { _eq: 'First', _exists: true },
      views: { _gte: 10, _lt: 100 }
    });

    expect(status).toBe(200);
    expect(body).toEqual({
      title: { _eq: 'First', _exists: true },
      views: { _gte: 10, _lt: 100 }
    });
  });

  test('rejects unknown operators with the error of the condition object', async () => {
    const { status, body } = await validated(app!, {
      title: { _eq: 'First', _bogus: 'x' }
    });

    expect(status).toBe(400);
    expect(body.message).toBe('body/title must NOT have additional properties');
  });

  test('keeps the operator value types untouched', async () => {
    const { body } = await validated(app!, {
      views: { _in: [1, 2, 3], _ne: 4 },
      enabled: { _eq: true }
    });

    expect(body).toEqual({
      views: { _in: [1, 2, 3], _ne: 4 },
      enabled: { _eq: true }
    });
  });

  test('keeps the logical operators given as objects', async () => {
    const { status, body } = await validated(app!, {
      _and: {
        title: { _eq: 'First' },
        views: { _gt: 10 }
      },
      _or: {
        title: { _like: 'Fir%' }
      }
    });

    expect(status).toBe(200);
    expect(body).toEqual({
      _and: {
        title: { _eq: 'First' },
        views: { _gt: 10 }
      },
      _or: {
        title: { _like: 'Fir%' }
      }
    });
  });

  test('keeps the logical operators given as lists', async () => {
    const { status, body } = await validated(app!, {
      _or: [{ title: 'First' }, { views: { _gt: 10 } }]
    });

    expect(status).toBe(200);
    expect(body).toEqual({
      _or: [{ title: 'First' }, { views: { _gt: 10 } }]
    });
  });

  test('rejects unknown fields inside logical operators', async () => {
    const { status } = await validated(app!, {
      _and: { title: 'First', unknownField: 'x' }
    });

    expect(status).toBe(400);
  });

  test('keeps a nested relation filter', async () => {
    const { status, body } = await validated(app!, {
      author: {
        _or: {
          firstName: { _eq: 'Ada' },
          lastName: { _like: 'Love%' }
        },
        loginAt: { _exists: true }
      }
    });

    expect(status).toBe(200);
    expect(body).toEqual({
      author: {
        _or: {
          firstName: { _eq: 'Ada' },
          lastName: { _like: 'Love%' }
        },
        loginAt: { _exists: true }
      }
    });
  });

  test('keeps a relation id shorthand without coercing it', async () => {
    const { body } = await validated(app!, {
      author: 5,
      tags: [1, 2]
    });

    expect(body).toEqual({ author: 5, tags: [1, 2] });
  });

  test('rejects unknown fields inside a list of relation filters', async () => {
    const { status } = await validated(app!, {
      tags: [{ name: 'news', unknownField: 'x' }]
    });

    expect(status).toBe(400);
  });

  test('preserves the value types of every plain value position', async () => {
    const { body } = await validated(app!, {
      views: 10,
      enabled: false,
      title: null,
      keywords: ['a', 1, true]
    });

    expect(body).toEqual({
      views: 10,
      enabled: false,
      title: null,
      keywords: ['a', 1, true]
    });
  });

  test('preserves the value types inside operator conditions', async () => {
    const { body } = await validated(app!, {
      views: { _eq: 10, _in: [1, 2], _between: [5, 15] },
      enabled: { _eq: false },
      title: { _ne: null }
    });

    expect(body).toEqual({
      views: { _eq: 10, _in: [1, 2], _between: [5, 15] },
      enabled: { _eq: false },
      title: { _ne: null }
    });
  });

  test('keeps the list relation quantifiers', async () => {
    const { status, body } = await validated(app!, {
      tags: { _some: { name: { _contains: 'news' } } }
    });

    expect(status).toBe(200);
    expect(body).toEqual({
      tags: { _some: { name: { _contains: 'news' } } }
    });
  });

  test('passes json field conditions through unvalidated', async () => {
    const { body } = await validated(app!, {
      meta: { size: { _gt: 50 }, anyStructure: { deep: true } }
    });

    expect(body).toEqual({
      meta: { size: { _gt: 50 }, anyStructure: { deep: true } }
    });
  });

  test('keeps the searchText property', async () => {
    const { body } = await validated(app!, { searchText: 'news' });

    expect(body).toEqual({ searchText: 'news' });
  });
});

describe('filter schema of the spatial fields', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    resetContext();
    createModel({
      name: 'Store',
      spatial: {
        location: { type: 'point' },
        secret: { type: 'point', hidden: true }
      }
    });
    app = await server(queryFilterName('Store'));
  });

  afterEach(async () => {
    await app.close();
  });

  test('accepts the spatial operators and a null', async () => {
    for (const location of [
      null,
      { _near: { point: [15.9, 45.8], maxDistance: 1000 } },
      { _near: { point: { lat: 45.8, lng: 15.9 }, maxDistance: 1000 } },
      {
        _near: {
          point: { type: 'Point', coordinates: [15.9, 45.8] },
          maxDistance: 10,
          minDistance: 1
        }
      },
      { _withinBox: [15, 45, 16, 46], _exists: true },
      {
        _within: {
          type: 'Polygon',
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 0]
            ]
          ]
        }
      },
      {
        _intersects: {
          type: 'LineString',
          coordinates: [
            [0, 0],
            [1, 1]
          ]
        }
      }
    ]) {
      const { status, body } = await validated(app, { location });
      expect(status).toBe(200);
      expect(body).toEqual({ location });
    }
  });

  test('rejects the other operators, the invalid values and the hidden fields', async () => {
    for (const filter of [
      { location: { _eq: 1 } },
      { location: { _near: { point: [200, 0], maxDistance: 1 } } },
      { location: { _near: { point: [0, 0] } } },
      { location: { _withinBox: [0, 0, 1] } },
      { location: { _within: { type: 'Point', coordinates: [0, 0] } } },
      { secret: null }
    ]) {
      expect((await validated(app, filter)).status).toBe(400);
    }
  });
});
