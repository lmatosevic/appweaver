import Fastify, { FastifyInstance } from 'fastify';
import fastifySwagger from '@fastify/swagger';
import fastifyMultipart from '@fastify/multipart';
import * as common from '@appweaver/common';
import {
  ErrorCode,
  QueryMethod,
  ResourceRoutesConfig,
  AuthError,
  ResourceError,
  TurnstileError
} from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { define, injectModel } from '@appweaver/core';
import { Readable } from 'node:stream';
import {
  createModel,
  currentView,
  ExportService,
  FileService
} from '@appweaver/data';
import { resourceRoutes } from '../../resource/resource-routes';
import { createRoutes } from '../../factory/create-routes';
import {
  applyRoutesExtensions,
  extendRoutes
} from '../../factory/extend-routes';
import { errorHandler } from '../../errors/error-handler';
import { ERROR_CODES_EXTENSION, ProblemDetailsSchema } from '../../errors';
import { createSchema, viewModel } from '../../resource/resource-schema';
import schemas from '../../server/schemas';
import { resetContext } from '@appweaver/testing';
import { linkModels } from '@appweaver/testing';
import { requestValidation } from '../../server/request-validation';
import { referencedSerializer } from '../../server/response-serialization';

const queryResponse = {
  resultCount: 0,
  totalCount: 0,
  nextCursor: null,
  prevCursor: null,
  items: []
};

const aggregateResponse = { total: {}, items: [] };

/**
 * Wraps a compiler factory of the server, so a route schema is compiled once
 * for all the servers of the tests rather than once for each one. A compiled
 * function depends only on the shared schemas, the options and the route, so
 * it is keyed by their JSON.
 */
function cached<F extends (...args: any[]) => (route: any) => unknown>(
  factory: F
): F {
  const compiled = new Map<string, unknown>();
  return ((externalSchemas: unknown, options: unknown) => {
    const prefix = JSON.stringify([externalSchemas, options]);
    let compile: ((route: unknown) => unknown) | undefined;
    return (route: unknown) => {
      const key = prefix + JSON.stringify(route);
      if (!compiled.has(key)) {
        compile ??= factory(externalSchemas, options);
        compiled.set(key, compile(route));
      }
      return compiled.get(key);
    };
  }) as F;
}

const buildValidator = cached(
  requestValidation().schemaController!.compilersFactory!.buildValidator!
);
const buildSerializer = cached(referencedSerializer());

const postResponse = {
  id: 1,
  title: 'Title',
  views: 1,
  publishedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
  createdById: null
};

/**
 * Mounts the resource routes of the `Post` model on a server with the
 * validation options of the application server, answering from a stub service
 * that records the options each route passed to it.
 */
const BULK_ACTIONS = [
  'bulkCreate',
  'bulkUpdate',
  'bulkReplace',
  'bulkDelete'
] as const;

async function server(
  routesConfig: Omit<ResourceRoutesConfig, 'modelName' | 'path'> = {},
  swagger: boolean = false,
  denyAuth: boolean = false,
  plugin?: (server: any) => void
): Promise<FastifyInstance> {
  // The default routes (the file ones), the bulk ones whose config the test sets too, the bulk replace one with the bulk
  // update one
  routesConfig = {
    actions: [
      'crud',
      'files',
      'aggregate',
      'export',
      ...BULK_ACTIONS.filter(
        (action) =>
          routesConfig[action] !== undefined ||
          (action === 'bulkReplace' && routesConfig.bulkUpdate !== undefined)
      )
    ],
    ...routesConfig
  };
  const app = Fastify({
    logger: false,
    ...requestValidation(),
    schemaController: {
      compilersFactory: { buildValidator, buildSerializer }
    }
  });

  define({ instance: app }, 'HttpServer', 'override');

  // Rejecting every request that is authenticated tells the public routes apart
  app.decorate('authenticate', () => async () => {
    if (denyAuth) {
      throw new AuthError(ErrorCode.AuthUnauthorized, 'Unauthorized');
    }
  });
  app.decorate('authenticateOptional', () => async () => {});
  app.decorate('recaptcha', async () => {});
  // Accepts a request carrying any token, as the verification is not tested here
  app.decorate('turnstile', async (request: any) => {
    if (!request.headers['x-turnstile-token']) {
      throw new TurnstileError(ErrorCode.TurnstileMissing, 'Missing', {
        header: 'x-turnstile-token'
      });
    }
  });
  app.setErrorHandler(errorHandler);

  // Registered at import time, before each test cleared the context
  app.addSchema(ProblemDetailsSchema);

  if (swagger) {
    await app.register(fastifySwagger, {
      openapi: {
        components: {
          securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } }
        }
      }
    });
  }

  app.register(schemas);
  app.register(plugin ?? resourceRoutes('Post', routesConfig), {
    prefix: '/posts'
  });

  await app.ready();
  return app;
}

describe('resource-routes', () => {
  let app: FastifyInstance | undefined;
  let service: {
    query: jest.Mock;
    aggregate: jest.Mock;
    update: jest.Mock;
    replace: jest.Mock;
    bulkCreate: jest.Mock;
    bulkUpdate: jest.Mock;
    bulkReplace: jest.Mock;
    bulkDelete: jest.Mock;
  };

  const request = async (
    method: 'GET' | 'POST',
    url: string,
    payload?: any
  ): Promise<{ status: number; body: any }> => {
    const response = await app!.inject({ method, url, payload });
    return { status: response.statusCode, body: response.json() };
  };

  const queryString = (params: Record<string, unknown>): string =>
    new URLSearchParams(
      Object.entries(params).map(([key, value]) => [
        key,
        typeof value === 'string' ? value : JSON.stringify(value)
      ])
    ).toString();

  /** The route names a request of every method reached, in a fixed order. */
  const reached = async (): Promise<string[]> => {
    const requests: [string, 'GET' | 'POST', string, any?][] = [
      ['GET /query', 'GET', '/posts/query'],
      ['POST /query', 'POST', '/posts/query', {}],
      ['GET /aggregate', 'GET', '/posts/aggregate?select={}'],
      ['POST /aggregate', 'POST', '/posts/aggregate', { select: {} }]
    ];

    const routes: string[] = [];
    for (const [route, method, url, payload] of requests) {
      service.query.mockClear();
      service.aggregate.mockClear();

      // A GET request missing its route falls through to GET /:id
      await request(method, url, payload);

      if (
        service.query.mock.calls.length ||
        service.aggregate.mock.calls.length
      ) {
        routes.push(route);
      }
    }
    return routes;
  };

  beforeEach(() => {
    resetContext();

    createModel({
      name: 'Post',
      scalars: {
        title: { type: 'string' },
        views: { type: 'int' },
        publishedAt: { type: 'dateTime' }
      }
    });
    linkModels();

    service = {
      query: jest.fn().mockResolvedValue(queryResponse),
      aggregate: jest.fn().mockResolvedValue(aggregateResponse),
      update: jest.fn().mockResolvedValue(postResponse),
      replace: jest.fn().mockResolvedValue(postResponse),
      bulkCreate: jest.fn(async (items: any[]) =>
        items.map(() => postResponse)
      ),
      bulkUpdate: jest.fn(async (items: any[]) =>
        items.map(() => postResponse)
      ),
      bulkReplace: jest.fn(async (items: any[]) =>
        items.map(() => postResponse)
      ),
      bulkDelete: jest.fn(async (ids: any[]) => ids.map(() => postResponse))
    };
    context.resource.services.set('Post', service as any);
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    delete (common as any).configOverrides.RESOURCE_QUERY_METHOD;
    delete (common as any).configOverrides.RESOURCE_AGGREGATE_METHOD;
    delete (common as any).configOverrides.SECURITY_TURNSTILE_ENABLED;
    delete (common as any).configOverrides.RESOURCE_BULK_MAX_ITEMS;
    delete (common as any).configOverrides.RESOURCE_BULK_RETURN_RECORDS;
  });

  describe('routes of a view', () => {
    let calls: (string | undefined)[];

    beforeEach(async () => {
      resetContext();
      createModel({
        name: 'Post',
        scalars: {
          title: { type: 'string' },
          views: { type: 'int' },
          publishedAt: { type: 'dateTime' }
        },
        views: {
          public: {
            read: { omit: ['publishedAt'], audit: false },
            write: { pick: ['views'] }
          }
        }
      });
      linkModels();
      calls = [];
      const record = (method: string) =>
        jest.fn(async () => {
          calls.push(`${method}:${currentView('Post')}`);
          return method === 'query' ? queryResponse : postResponse;
        });
      service = {
        ...service,
        query: record('query'),
        update: record('update'),
        find: record('find')
      } as any;
      context.resource.services.set('Post', service as any);
      app = await server({
        view: 'public',
        actions: ['find', 'query', 'update']
      });
    });

    test('answers the fields of the view, through it', async () => {
      const response = await app!.inject({ method: 'GET', url: '/posts/1' });

      expect(response.json()).toEqual({ id: 1, title: 'Title', views: 1 });
      expect(calls).toEqual(['find:public']);
    });

    test('writes the fields of the view only', async () => {
      const allowed = await app!.inject({
        method: 'PATCH',
        url: '/posts/1',
        payload: { views: 2 }
      });
      const refused = await app!.inject({
        method: 'PATCH',
        url: '/posts/1',
        payload: { title: 'Renamed' }
      });

      expect(allowed.statusCode).toBe(200);
      expect(refused.statusCode).toBe(400);
      expect(calls).toEqual(['update:public']);
    });

    test('filters by the fields the view reads only', async () => {
      const allowed = await request('POST', '/posts/query', {
        filter: { title: 'news' }
      });
      const refused = await request('POST', '/posts/query', {
        filter: { publishedAt: { _gt: '2026-01-01' } }
      });

      expect(allowed.status).toBe(200);
      expect(refused.status).toBe(400);
    });

    test('exports through the view', async () => {
      await app!.close();
      define(
        {
          exportCsv: jest.fn(async () => {
            calls.push(`export:${currentView('Post')}`);
            return {
              stream: Readable.from(['id\n']),
              mimeType: 'text/csv',
              fileName: 'posts.csv'
            };
          })
        },
        ExportService as any
      );
      app = await server({ view: 'public', actions: ['export'] });

      const response = await app.inject({
        method: 'POST',
        url: '/posts/export',
        payload: {}
      });

      expect(response.statusCode).toBe(200);
      expect(calls).toEqual(['export:public']);
    });

    test('refuses a view the model does not declare', () => {
      expect(() => viewModel(injectModel('Post'), 'admin')).toThrow(
        "The model Post has no view 'admin', only public"
      );
    });
  });

  describe('resourceRoutes', () => {
    describe('route methods', () => {
      test('registers only the POST routes by default', async () => {
        app = await server();

        expect(await reached()).toEqual(['POST /query', 'POST /aggregate']);
      });

      test('registers only the GET routes for the get method', async () => {
        app = await server({
          query: { method: 'get' },
          aggregate: { method: QueryMethod.Get }
        });

        expect(await reached()).toEqual(['GET /query', 'GET /aggregate']);
      });

      test('registers both routes for the get-post method', async () => {
        app = await server({
          query: { method: 'get-post' },
          aggregate: { method: 'get-post' }
        });

        expect(await reached()).toEqual([
          'GET /query',
          'POST /query',
          'GET /aggregate',
          'POST /aggregate'
        ]);
      });

      test('configures the query and aggregate routes independently', async () => {
        app = await server({ query: { method: 'get' } });

        expect(await reached()).toEqual(['GET /query', 'POST /aggregate']);
      });

      test('falls back to the RESOURCE_QUERY_METHOD config', async () => {
        (common as any).configOverrides.RESOURCE_QUERY_METHOD = QueryMethod.Get;
        app = await server();

        expect(await reached()).toEqual(['GET /query', 'POST /aggregate']);
      });

      test('falls back to the RESOURCE_AGGREGATE_METHOD config', async () => {
        (common as any).configOverrides.RESOURCE_AGGREGATE_METHOD =
          QueryMethod.GetPost;
        app = await server();

        expect(await reached()).toEqual([
          'POST /query',
          'GET /aggregate',
          'POST /aggregate'
        ]);
      });

      test('prefers the route method over the config', async () => {
        (common as any).configOverrides.RESOURCE_QUERY_METHOD = QueryMethod.Get;
        (common as any).configOverrides.RESOURCE_AGGREGATE_METHOD =
          QueryMethod.Get;
        app = await server({
          query: { method: 'post' },
          aggregate: { method: 'get-post' }
        });

        expect(await reached()).toEqual([
          'POST /query',
          'GET /aggregate',
          'POST /aggregate'
        ]);
      });

      test('registers no route of an action left out', async () => {
        app = await server({
          actions: ['find', 'create', 'update', 'replace', 'delete'],
          query: { method: 'get-post' },
          aggregate: { method: 'get-post' }
        });

        expect(await reached()).toEqual([]);
      });
    });

    describe('extended routes', () => {
      test('registers the actions of an extension of the routes', async () => {
        const routes = createRoutes({ modelName: 'Post', actions: ['crud'] });
        extendRoutes('Post', {
          actions: ['find', 'query'],
          query: { method: 'get' }
        });
        applyRoutesExtensions();

        app = await server({}, false, false, routes.handler);

        expect(await reached()).toEqual(['GET /query']);
        const update = await app.inject({
          method: 'PATCH',
          url: '/posts/1',
          payload: { title: 'Title' }
        });
        expect(update.statusCode).toBe(404);
      });
    });

    describe('route defaults', () => {
      const status = async (
        method: 'GET' | 'POST',
        url: string,
        payload?: any
      ) => (await request(method, url, payload)).status;

      test('applies the default method to the query and aggregate routes', async () => {
        app = await server({ defaults: { method: 'get' } });

        expect(await reached()).toEqual(['GET /query', 'GET /aggregate']);
      });

      test('prefers the method a route sets', async () => {
        app = await server({
          defaults: { method: 'get-post' },
          aggregate: { method: 'post' }
        });

        expect(await reached()).toEqual([
          'GET /query',
          'POST /query',
          'POST /aggregate'
        ]);
      });

      test('registers the listed actions only', async () => {
        app = await server({ actions: ['query'] });

        expect(await reached()).toEqual(['POST /query']);
        expect(await status('GET', '/posts/1')).toBe(404);
      });

      test('applies the default access, unless a route sets its own', async () => {
        app = await server(
          { defaults: { public: true }, query: { roles: ['Admin'] } },
          false,
          true
        );

        expect(await status('POST', '/posts/aggregate', { select: {} })).toBe(
          200
        );
        expect(await status('POST', '/posts/query', {})).toBe(401);
      });
    });

    describe('update routes', () => {
      const full = {
        title: 'Title',
        views: 1,
        publishedAt: postResponse.publishedAt
      };

      const send = async (method: 'PUT' | 'PATCH', payload: any) => {
        service.update.mockClear();
        service.replace.mockClear();
        const response = await app!.inject({
          method,
          url: '/posts/1',
          payload
        });
        return { status: response.statusCode, body: response.json() };
      };

      /** The update routes registered, told apart by the service method they call. */
      const updateRoutes = async (): Promise<string[]> => {
        const routes: string[] = [];
        if ((await send('PUT', full)).status === 200) {
          routes.push('PUT');
        }
        if ((await send('PATCH', full)).status === 200) {
          routes.push('PATCH');
        }
        return routes;
      };

      test('registers both routes', async () => {
        app = await server();

        expect(await updateRoutes()).toEqual(['PUT', 'PATCH']);
      });

      test('ignores the query method of the route defaults', async () => {
        app = await server({ defaults: { method: 'get' } });

        expect(await updateRoutes()).toEqual(['PUT', 'PATCH']);
      });

      test('registers no update route without the update actions', async () => {
        app = await server({ actions: ['find', 'query', 'create', 'delete'] });

        expect(await updateRoutes()).toEqual([]);
      });

      test('registers the update or the replace route alone', async () => {
        app = await server({
          actions: ['find', 'query', 'create', 'update', 'delete']
        });
        expect(await updateRoutes()).toEqual(['PATCH']);
        await app.close();

        app = await server({
          actions: ['find', 'query', 'create', 'replace', 'delete']
        });
        expect(await updateRoutes()).toEqual(['PUT']);
      });

      test('applies the update access to the replace route, unless it sets its own', async () => {
        app = await server({ update: { public: true } }, false, true);
        expect(await updateRoutes()).toEqual(['PUT', 'PATCH']);
        await app.close();

        app = await server(
          { update: { public: true }, replace: { roles: ['Admin'] } },
          false,
          true
        );
        expect(await updateRoutes()).toEqual(['PATCH']);
      });

      test('updates the given fields with PATCH', async () => {
        app = await server();

        const { status } = await send('PATCH', { title: 'Patched' });

        expect(status).toBe(200);
        expect(service.update).toHaveBeenCalledWith(
          1,
          { title: 'Patched' },
          {}
        );
        expect(service.replace).not.toHaveBeenCalled();
      });

      test('passes If-Match to the update and answers the ETag', async () => {
        app = await server();
        service.update.mockResolvedValueOnce({
          ...postResponse,
          updatedAt: '2026-11-01T12:00:00.000Z'
        });

        const response = await app.inject({
          method: 'PATCH',
          url: '/posts/1',
          payload: { title: 'Patched' },
          headers: { 'if-match': '"2026-11-01T11:00:00.000Z"' }
        });

        expect(service.update).toHaveBeenCalledWith(
          1,
          { title: 'Patched' },
          { ifMatch: '"2026-11-01T11:00:00.000Z"' }
        );
        expect(response.headers.etag).toBe('"2026-11-01T12:00:00.000Z"');
      });

      test('replaces the resource with PUT', async () => {
        app = await server();

        const { status } = await send('PUT', full);

        expect(status).toBe(200);
        expect(service.replace).toHaveBeenCalledWith(1, full, {});
        expect(service.update).not.toHaveBeenCalled();
      });

      test('rejects a PUT body missing a required field', async () => {
        app = await server();

        const { status, body } = await send('PUT', { title: 'Title' });

        expect(status).toBe(400);
        expect(body.code).toBe(ErrorCode.ValidationFailed);
        expect(service.replace).not.toHaveBeenCalled();
      });

      test('documents the error codes a route adds to the ones of the framework', () => {
        const schema = createSchema(
          'Post',
          {} as any,
          {} as any,
          {},
          { create: [ErrorCode.AuthApiKeyPermissionDenied] }
        );
        const codes = (route: any) =>
          Object.values(route.response['4xx'][ERROR_CODES_EXTENSION]).flat();

        expect(codes(schema.createSchema)).toContain(
          ErrorCode.AuthApiKeyPermissionDenied
        );
        expect(codes(schema.updateSchema)).not.toContain(
          ErrorCode.AuthApiKeyPermissionDenied
        );
      });

      test('documents the spatial errors of a model with spatial fields only', () => {
        const codes = (route: any) =>
          Object.values(route.response['4xx'][ERROR_CODES_EXTENSION]).flat();
        const plain = createSchema('Post', {} as any, {} as any);
        expect(codes(plain.createSchema)).not.toContain(
          ErrorCode.SpatialInvalidGeometry
        );

        createModel({
          name: 'Store',
          spatial: { location: { type: 'point' } }
        });
        linkModels();
        const schema = createSchema('Store', {} as any, {} as any);
        expect(codes(schema.createSchema)).toContain(
          ErrorCode.SpatialInvalidGeometry
        );
        expect(codes(schema.updateSchema)).toContain(
          ErrorCode.SpatialInvalidGeometry
        );
        for (const route of [
          schema.querySchema,
          schema.queryGetSchema,
          schema.aggregateSchema,
          schema.aggregateGetSchema,
          schema.exportSchema
        ]) {
          expect(codes(route)).toEqual(
            expect.arrayContaining([
              ErrorCode.SpatialInvalidFilter,
              ErrorCode.SpatialTooManyCandidates
            ])
          );
        }
      });

      test('documents both operations on the same path', async () => {
        app = await server({}, true);
        const document = (app as any).swagger();

        const item = document.paths['/posts/{id}'];
        expect(Object.keys(item)).toEqual(
          expect.arrayContaining(['put', 'patch'])
        );
        expect(item.put.summary).toBe('Replace post data');
        expect(item.patch.summary).toBe('Update post data');
      });
    });

    describe('bulk routes', () => {
      const full = {
        title: 'Title',
        views: 1,
        publishedAt: postResponse.publishedAt
      };

      const send = async (
        method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
        payload: any
      ) => {
        const response = await app!.inject({
          method,
          url: '/posts/bulk',
          payload
        });
        return { status: response.statusCode, body: response.json() };
      };

      const enabled = {};
      const all = {
        bulkCreate: enabled,
        bulkUpdate: enabled,
        bulkDelete: enabled
      };

      test('registers no bulk route by default', async () => {
        app = await server({ actions: ['crud'] });

        expect((await send('POST', [full])).status).toBe(404);
        // The single routes take the path as an id, which fails validation
        expect((await send('DELETE', [1])).status).toBe(400);
        expect((await send('PATCH', [])).status).toBe(400);
        expect((await send('PUT', [])).status).toBe(400);
        expect(service.bulkCreate).not.toHaveBeenCalled();
        expect(service.bulkDelete).not.toHaveBeenCalled();
      });

      test('registers the listed bulk routes', async () => {
        app = await server({ actions: ['crud', 'bulkCreate', 'bulkDelete'] });

        expect((await send('POST', [full])).status).toBe(201);
        expect((await send('DELETE', [1])).status).toBe(200);
        // The bulk update routes stay disabled, so PATCH reaches PATCH /:id
        expect((await send('PATCH', [{ id: 1, data: {} }])).status).toBe(400);
        expect(service.bulkUpdate).not.toHaveBeenCalled();
      });

      test('creates every item, responding with the created records', async () => {
        app = await server({ bulkCreate: enabled });

        const { status, body } = await send('POST', [full, full]);

        expect(status).toBe(201);
        expect(body).toEqual([postResponse, postResponse]);
        expect(service.bulkCreate).toHaveBeenCalledWith([full, full]);
      });

      test('updates and replaces every item by its id', async () => {
        app = await server({ bulkUpdate: enabled });

        const patched = await send('PATCH', [
          { id: 1, data: { title: 'One' } },
          { id: 2, data: { views: 3 } }
        ]);
        const replaced = await send('PUT', [{ id: 1, data: full }]);

        expect(patched.body).toEqual([postResponse, postResponse]);
        expect(service.bulkUpdate).toHaveBeenCalledWith([
          { id: 1, data: { title: 'One' } },
          { id: 2, data: { views: 3 } }
        ]);
        expect(replaced.body).toEqual([postResponse]);
        expect(service.bulkReplace).toHaveBeenCalledWith([
          { id: 1, data: full }
        ]);
      });

      test('deletes every item by its id', async () => {
        app = await server({ bulkDelete: enabled });

        const { status, body } = await send('DELETE', [1, 2, 3]);

        expect(status).toBe(200);
        expect(body).toEqual([postResponse, postResponse, postResponse]);
        expect(service.bulkDelete).toHaveBeenCalledWith([1, 2, 3]);
      });

      test('validates every item of the request', async () => {
        app = await server({
          ...all
        });

        expect((await send('POST', [full, { title: 'Title' }])).status).toBe(
          400
        );
        expect(
          (await send('PUT', [{ id: 1, data: { title: 'Title' } }])).status
        ).toBe(400);
        expect(
          (await send('PATCH', [{ id: 1, data: { unknown: 1 } }])).status
        ).toBe(400);
        expect((await send('PATCH', [{ data: { title: 'x' } }])).status).toBe(
          400
        );
        expect((await send('DELETE', [1, 1])).status).toBe(400);
        expect(service.bulkCreate).not.toHaveBeenCalled();
        expect(service.bulkUpdate).not.toHaveBeenCalled();
        expect(service.bulkReplace).not.toHaveBeenCalled();
        expect(service.bulkDelete).not.toHaveBeenCalled();
      });

      test('rejects an empty request and one over the maximum items', async () => {
        (common as any).configOverrides.RESOURCE_BULK_MAX_ITEMS = 2;
        app = await server({
          bulkCreate: enabled,
          bulkDelete: { maxItems: 3 }
        });

        expect((await send('POST', [])).status).toBe(400);
        expect((await send('POST', [full, full, full])).status).toBe(400);
        expect((await send('DELETE', [1, 2, 3])).status).toBe(200);
        expect((await send('DELETE', [1, 2, 3, 4])).status).toBe(400);
      });

      test('responds with the error of a failed bulk', async () => {
        app = await server({ bulkDelete: enabled });
        service.bulkDelete.mockRejectedValueOnce(
          new ResourceError(ErrorCode.ResourceNotFound, 'Post not found', {
            model: 'Post',
            id: 2
          })
        );

        const { status, body } = await send('DELETE', [1, 2]);

        expect(status).toBe(404);
        expect(body.code).toBe(ErrorCode.ResourceNotFound);
      });

      test('applies the route defaults and its own access', async () => {
        app = await server(
          {
            defaults: { public: true },
            bulkCreate: enabled,
            bulkDelete: { roles: ['Admin'] }
          },
          false,
          true
        );

        expect((await send('POST', [full])).status).toBe(201);
        expect((await send('DELETE', [1])).status).toBe(401);
      });

      test('inherits the config of the single route', async () => {
        app = await server(
          {
            delete: { public: true },
            bulkCreate: enabled,
            bulkDelete: enabled
          },
          false,
          true
        );

        expect((await send('DELETE', [1])).status).toBe(200);
        expect((await send('POST', [full])).status).toBe(401);
      });

      test('prefers its own access over the one of the single route', async () => {
        app = await server(
          {
            delete: { public: true },
            bulkDelete: { roles: ['Admin'] }
          },
          false,
          true
        );

        expect((await send('DELETE', [1])).status).toBe(401);
      });

      test('registers a bulk route without its single route', async () => {
        app = await server({ actions: ['bulkCreate'] });

        expect((await send('POST', [full])).status).toBe(201);
      });

      test('configures the bulk replace route apart from the bulk update one', async () => {
        app = await server(
          {
            bulkUpdate: { public: true, maxItems: 3 },
            bulkReplace: { maxItems: 1 }
          },
          false,
          true
        );
        const items = [
          { id: 1, data: full },
          { id: 2, data: full }
        ];

        expect((await send('PATCH', items)).status).toBe(200);
        expect((await send('PUT', items)).status).toBe(400);
        expect((await send('PUT', [items[0]])).status).toBe(200);
      });

      test('registers the bulk update route without the bulk replace one', async () => {
        app = await server({ actions: ['crud', 'bulkUpdate'] });

        expect((await send('PATCH', [{ id: 1, data: {} }])).status).toBe(200);
        // PUT reaches PUT /:id, whose id fails validation
        expect((await send('PUT', [{ id: 1, data: full }])).status).toBe(400);
        expect(service.bulkReplace).not.toHaveBeenCalled();
      });

      test('inherits the replace access on the bulk replace route', async () => {
        app = await server(
          {
            update: { public: true },
            replace: { roles: ['Admin'] },
            bulkUpdate: enabled
          },
          false,
          true
        );

        expect((await send('PATCH', [{ id: 1, data: {} }])).status).toBe(200);
        expect((await send('PUT', [{ id: 1, data: full }])).status).toBe(401);
      });

      test('responds with the records deleted by their own id', async () => {
        app = await server({ bulkDelete: enabled });
        service.bulkDelete.mockResolvedValueOnce([postResponse]);

        const { body } = await send('DELETE', [1, 2]);

        expect(body).toEqual([postResponse]);
      });

      test('responds with the count of the items when the config returns no records', async () => {
        (common as any).configOverrides.RESOURCE_BULK_RETURN_RECORDS = false;
        app = await server(all);
        service.bulkDelete.mockResolvedValueOnce([postResponse]);

        const created = await send('POST', [full, full]);
        const patched = await send('PATCH', [{ id: 1, data: {} }]);
        const replaced = await send('PUT', [{ id: 1, data: full }]);
        // The ids an earlier cascade removed count as deleted
        const deleted = await send('DELETE', [1, 2]);

        expect(created).toEqual({
          status: 201,
          body: { success: true, count: 2 }
        });
        expect(patched.body).toEqual({ success: true, count: 1 });
        expect(replaced.body).toEqual({ success: true, count: 1 });
        expect(deleted.body).toEqual({ success: true, count: 2 });
      });

      test('prefers the returnRecords option of a bulk route over the config', async () => {
        (common as any).configOverrides.RESOURCE_BULK_RETURN_RECORDS = false;
        app = await server({
          bulkCreate: { returnRecords: true },
          bulkDelete: enabled
        });

        expect((await send('POST', [full])).body).toEqual([postResponse]);
        expect((await send('DELETE', [1])).body).toEqual({
          success: true,
          count: 1
        });
      });

      test('documents the bulk operations', async () => {
        app = await server(all, true);
        const document = (app as any).swagger();

        const bulk = document.paths['/posts/bulk'];
        expect(Object.keys(bulk).sort()).toEqual([
          'delete',
          'patch',
          'post',
          'put'
        ]);
        expect(
          bulk.delete.requestBody.content['application/json']
        ).toBeDefined();
        // Every bulk route responds with the records of its single route
        const single =
          document.paths['/posts'].post.responses['201'].content[
            'application/json'
          ].schema;
        const responses = [
          bulk.post.responses['201'],
          bulk.patch.responses['200'],
          bulk.put.responses['200'],
          bulk.delete.responses['200']
        ];
        for (const response of responses) {
          const schema = response.content['application/json'].schema;
          expect(schema.type).toBe('array');
          expect(schema.items).toEqual(single);
        }
      });

      test('documents the count response of a route returning no records', async () => {
        app = await server(
          { ...all, bulkUpdate: { returnRecords: false } },
          true
        );
        const document = (app as any).swagger();

        const bulk = document.paths['/posts/bulk'];
        // The count response is a shared model, referenced from the components
        const schema = (response: any) => {
          const { $ref, ...inline } =
            response.content['application/json'].schema;
          return $ref
            ? document.components.schemas[$ref.split('/').pop()]
            : inline;
        };
        expect(schema(bulk.post.responses['201']).type).toBe('array');
        for (const response of [
          bulk.patch.responses['200'],
          bulk.put.responses['200']
        ]) {
          expect(schema(response).type).toBe('object');
          expect(Object.keys(schema(response).properties)).toEqual([
            'success',
            'count'
          ]);
        }
      });
    });

    describe('bot checks', () => {
      const status = async (
        url: string,
        payload: any,
        headers: Record<string, string> = {}
      ) =>
        (await app!.inject({ method: 'POST', url, payload, headers }))
          .statusCode;

      test('verifies the Turnstile token of a route enabling it', async () => {
        app = await server({ query: { turnstile: true } });

        expect(await status('/posts/query', {})).toBe(400);
        expect(
          await status('/posts/query', {}, { 'x-turnstile-token': 'token' })
        ).toBe(200);
        expect(await status('/posts/aggregate', { select: {} })).toBe(200);
      });

      test('verifies the Turnstile token of a route naming its action', async () => {
        app = await server({ query: { turnstileAction: 'search' } });

        expect(await status('/posts/query', {})).toBe(400);
      });

      test('applies the default Turnstile check, unless a route disables it', async () => {
        app = await server({
          defaults: { turnstile: true },
          aggregate: { turnstile: false }
        });

        expect(await status('/posts/query', {})).toBe(400);
        expect(await status('/posts/aggregate', { select: {} })).toBe(200);
      });

      test('documents the Turnstile header of an enabled route', async () => {
        (common as any).configOverrides.SECURITY_TURNSTILE_ENABLED = true;
        app = await server({ query: { turnstile: true } }, true);
        const document = (app as any).swagger();

        const query = document.paths['/posts/query'].post;
        const aggregate = document.paths['/posts/aggregate'].post;
        const header = (operation: any) =>
          (operation.parameters ?? []).find(
            (p: any) => p.in === 'header' && p.name === 'x-turnstile-token'
          );

        expect(header(query)?.required).toBe(true);
        expect(header(aggregate)).toBeUndefined();
      });
    });

    describe('filter complexity', () => {
      const oversized = {
        _or: Array.from({ length: 2001 }, (_, index) => ({ views: index }))
      };

      beforeEach(async () => {
        app = await server({
          query: { method: 'get-post' },
          aggregate: { method: 'get-post' },
          export: {}
        });
      });

      test.each([
        ['POST', '/posts/query', { filter: oversized }],
        [
          'GET',
          `/posts/query?filter=${encodeURIComponent(JSON.stringify({ id: { _in: Array.from({ length: 2001 }, (_, index) => index) } }))}`,
          undefined
        ],
        [
          'POST',
          '/posts/aggregate',
          { select: { views: { sum: true } }, filter: oversized }
        ],
        ['POST', '/posts/export', { filter: oversized }]
      ])(
        'refuses %s %s before validating the request',
        async (method, url, payload) => {
          const { status, body } = await request(method as any, url, payload);

          expect(status).toBe(400);
          expect(body.code).toBe(ErrorCode.ResourceFilterTooComplex);
          expect(service.query).not.toHaveBeenCalled();
          expect(service.aggregate).not.toHaveBeenCalled();
        }
      );
    });

    describe('GET /query', () => {
      beforeEach(async () => {
        app = await server({ query: { method: 'get-post' } });
      });

      test('passes the query parameters to the service as the query options', async () => {
        const { status, body } = await request(
          'GET',
          `/posts/query?${queryString({
            filter: { views: { _gte: 10 } },
            page: '2',
            size: '20',
            sort: '-publishedAt,id',
            cursor: 'abc',
            totalCount: 'false'
          })}`
        );

        expect(status).toBe(200);
        expect(body).toEqual(queryResponse);
        expect(service.query).toHaveBeenCalledWith({
          filter: { views: { _gte: 10 } },
          page: 2,
          size: 20,
          sort: '-publishedAt,id',
          cursor: 'abc',
          totalCount: false
        });
      });

      test('passes the same options as the equal POST request', async () => {
        const options = {
          filter: { title: { _contains: 'news' } },
          size: 5,
          sort: { views: 'desc' }
        };

        await request('POST', '/posts/query', options);
        await request('GET', `/posts/query?${queryString(options)}`);

        expect(service.query.mock.calls[1][0]).toEqual(
          service.query.mock.calls[0][0]
        );
      });

      test('accepts the sort as a JSON-encoded object', async () => {
        await request(
          'GET',
          `/posts/query?${queryString({ sort: { views: 'desc' } })}`
        );

        expect(service.query.mock.calls[0][0].sort).toEqual({ views: 'desc' });
      });

      test('rejects an unknown filter field', async () => {
        const { status, body } = await request(
          'GET',
          `/posts/query?${queryString({ filter: { views: 1, unknown: 2 } })}`
        );

        expect(status).toBe(400);
        expect(body).toMatchObject({
          code: ErrorCode.ValidationFailed,
          errors: [
            {
              field: 'filter.unknown',
              rule: 'additionalProperties',
              message: 'is not allowed',
              pointer: '#/querystring/filter/unknown'
            }
          ]
        });
        expect(service.query).not.toHaveBeenCalled();
      });

      test('rejects an unknown query parameter', async () => {
        const { status, body } = await request(
          'GET',
          `/posts/query?${queryString({ other: 'x' })}`
        );

        expect(status).toBe(400);
        expect(body.errors).toEqual([
          expect.objectContaining({ field: 'other', message: 'is not allowed' })
        ]);
        expect(service.query).not.toHaveBeenCalled();
      });

      test('reports an invalid sort and filter together', async () => {
        const { status, body } = await request(
          'GET',
          `/posts/query?${queryString({
            sort: { titel: 'asc' },
            filter: { _or: [{ views: 1 }, { bogus: 2 }] }
          })}`
        );

        expect(status).toBe(400);
        expect(body.errors).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ field: 'sort.titel' }),
            expect.objectContaining({ field: 'filter._or.1.bogus' })
          ])
        );
        expect(body.errors).toHaveLength(2);
      });

      test('rejects a malformed JSON filter', async () => {
        const { status, body } = await request(
          'GET',
          '/posts/query?filter={views'
        );

        expect(status).toBe(400);
        expect(body).toMatchObject({
          code: ErrorCode.ResourceInvalidQueryParameter,
          detail: expect.stringContaining("'filter'")
        });
        expect(service.query).not.toHaveBeenCalled();
      });

      test('rejects a repeated filter', async () => {
        const { status } = await request(
          'GET',
          '/posts/query?filter={}&filter={}'
        );

        expect(status).toBe(400);
        expect(service.query).not.toHaveBeenCalled();
      });

      test('rejects a filter that fails validation', async () => {
        const { status } = await request('GET', '/posts/query?filter=[1]');

        expect(status).toBe(400);
        expect(service.query).not.toHaveBeenCalled();
      });

      test('rejects a page size outside of the allowed range', async () => {
        const { status } = await request('GET', '/posts/query?size=5000');

        expect(status).toBe(400);
      });
    });

    describe('GET /aggregate', () => {
      beforeEach(async () => {
        app = await server({ aggregate: { method: 'get' } });
      });

      test('passes the query parameters to the service as the aggregate options', async () => {
        const { status, body } = await request(
          'GET',
          `/posts/aggregate?${queryString({
            select: { views: { sum: true, avg: true } },
            filter: { title: 'news' },
            dateField: 'publishedAt',
            from: '2026-01-01T00:00:00.000Z',
            to: '2026-02-01T00:00:00.000Z',
            interval: '1d'
          })}`
        );

        expect(status).toBe(200);
        expect(body).toEqual(aggregateResponse);
        expect(service.aggregate).toHaveBeenCalledWith({
          select: { views: { sum: true, avg: true } },
          filter: { title: 'news' },
          dateField: 'publishedAt',
          from: '2026-01-01T00:00:00.000Z',
          to: '2026-02-01T00:00:00.000Z',
          interval: '1d'
        });
      });

      test('requires the selection', async () => {
        const { status } = await request('GET', '/posts/aggregate');

        expect(status).toBe(400);
        expect(service.aggregate).not.toHaveBeenCalled();
      });

      test('rejects a malformed JSON selection', async () => {
        const { status, body } = await request(
          'GET',
          '/posts/aggregate?select=views'
        );

        expect(status).toBe(400);
        expect(body).toMatchObject({
          code: ErrorCode.ResourceInvalidQueryParameter,
          detail: expect.stringContaining("'select'")
        });
      });

      test('rejects a date field the model does not declare', async () => {
        const { status } = await request(
          'GET',
          `/posts/aggregate?${queryString({ select: {}, dateField: 'title' })}`
        );

        expect(status).toBe(400);
      });
    });

    describe('OpenAPI document', () => {
      const parameters = async (url: string): Promise<any[]> => {
        app = await server(
          { query: { method: 'get-post' }, aggregate: { method: 'get-post' } },
          true
        );
        const document = (app as any).swagger();
        return document.paths[url].get.parameters;
      };

      test('documents the JSON-encoded query parameters as content', async () => {
        const params = await parameters('/posts/query');
        const filter = params.find((p) => p.name === 'filter');

        expect(filter.in).toBe('query');
        expect(filter.content['application/json'].schema).toBeDefined();
        expect(filter.schema).toBeUndefined();
      });

      test('documents the plain query parameters with a schema', async () => {
        const params = await parameters('/posts/query');
        const names = params.map((p) => p.name);

        expect(names).toEqual(
          expect.arrayContaining([
            'filter',
            'sort',
            'page',
            'size',
            'cursor',
            'totalCount'
          ])
        );
        expect(params.find((p) => p.name === 'page').schema.type).toBe(
          'number'
        );
        expect(params.find((p) => p.name === 'sort').content).toBeUndefined();
      });

      test('documents the required aggregate selection as content', async () => {
        const params = await parameters('/posts/aggregate');
        const select = params.find((p) => p.name === 'select');

        expect(select.required).toBe(true);
        expect(select.content['application/json'].schema).toBeDefined();
      });

      test('keeps the POST operations next to the GET ones', async () => {
        app = await server({ query: { method: 'get-post' } }, true);
        const document = (app as any).swagger();

        expect(Object.keys(document.paths['/posts/query'])).toEqual(
          expect.arrayContaining(['get', 'post'])
        );
      });
    });

    describe('file version routes', () => {
      const fileService = {
        listVersions: jest.fn().mockResolvedValue([]),
        deleteVersions: jest.fn().mockResolvedValue([])
      };
      const resource = { id: 1 };
      const client = { name: 'Post' };

      const filesModel = (files: Record<string, any>) => {
        resetContext();
        createModel({ name: 'File', scalars: { name: { type: 'string' } } });
        createModel({ name: 'Post', files });
        linkModels();
        context.resource.services.set('Post', {
          find: jest.fn().mockResolvedValue(resource),
          client
        } as any);
        define(fileService, FileService as any);
      };

      beforeEach(() => {
        (common as any).configOverrides.STORAGE_VERSIONS_ENABLED = true;
        filesModel({ cover: {}, gallery: { array: true } });
      });

      afterEach(() => {
        delete (common as any).configOverrides.STORAGE_VERSIONS_ENABLED;
        jest.clearAllMocks();
      });

      test('lists the versions of a file', async () => {
        app = await server();

        const response = await request(
          'GET',
          '/posts/1/file-versions?name=cover.png'
        );

        expect(response.status).toBe(200);
        expect(fileService.listVersions).toHaveBeenCalledWith(
          'cover.png',
          resource,
          client
        );
      });

      test('deletes versions of the files', async () => {
        app = await server();
        const versions = {
          cover: { name: 'cover.png', version: 'latest' },
          gallery: [{ name: 'a.png', version: 2 }]
        };

        const response = await request(
          'POST',
          '/posts/1/delete-file-versions',
          versions
        );

        expect(response.status).toBe(200);
        expect(fileService.deleteVersions).toHaveBeenCalledWith(
          versions,
          resource,
          client
        );
      });

      test('rejects a version that is neither a number nor latest', async () => {
        app = await server();

        const response = await request(
          'POST',
          '/posts/1/delete-file-versions',
          {
            cover: { name: 'cover.png', version: 'first' }
          }
        );

        expect(response.status).toBe(400);
      });

      test('inherits the config of the file delete route', async () => {
        app = await server({ fileDelete: { public: true } }, false, true);

        expect(
          (await request('POST', '/posts/1/delete-file-versions', {})).status
        ).toBe(200);
        expect(
          (await request('GET', '/posts/1/file-versions?name=a')).status
        ).toBe(401);
      });

      test('registers no routes with file versions disabled', async () => {
        delete (common as any).configOverrides.STORAGE_VERSIONS_ENABLED;
        app = await server();

        expect(
          (await request('POST', '/posts/1/delete-file-versions', {})).status
        ).toBe(404);
      });

      test('registers no routes without a field keeping versions', async () => {
        filesModel({ cover: { versions: false } });
        app = await server();

        expect(
          (await request('POST', '/posts/1/delete-file-versions', {})).status
        ).toBe(404);
      });

      test('excludes a route on its own', async () => {
        app = await server({ fileVersions: { exclude: true } });

        expect(
          (await request('GET', '/posts/1/file-versions?name=a')).status
        ).not.toBe(200);
        expect(
          (await request('POST', '/posts/1/delete-file-versions', {})).status
        ).toBe(200);
      });
    });

    describe('file routes', () => {
      const fileService = {
        saveFiles: jest.fn().mockResolvedValue([]),
        deleteFiles: jest.fn().mockResolvedValue([]),
        listVersions: jest.fn().mockResolvedValue([]),
        deleteVersions: jest.fn().mockResolvedValue([])
      };

      /** Whether an upload, a file deletion, a version listing and a version deletion reach a route. */
      const fileRoutes = async (): Promise<boolean[]> =>
        [
          (
            await app!.inject({
              method: 'POST',
              url: '/posts/1/files',
              headers: { 'content-type': 'multipart/form-data; boundary=x' },
              payload: '--x--\r\n'
            })
          ).statusCode,
          (await request('POST', '/posts/1/delete-files', {})).status,
          (await request('GET', '/posts/1/file-versions?name=a')).status,
          (await request('POST', '/posts/1/delete-file-versions', {})).status
        ].map((status) => status !== 404);

      const filesModel = (views: Record<string, any>) => {
        resetContext();
        createModel({ name: 'File', scalars: { name: { type: 'string' } } });
        createModel({
          name: 'Post',
          scalars: { title: { type: 'string' }, seo: { type: 'json' } },
          files: { cover: {}, gallery: { array: true } },
          views
        });
        linkModels();
        context.resource.services.set('Post', {
          find: jest.fn().mockResolvedValue({ id: 1 }),
          client: { name: 'Post' }
        } as any);
        define(fileService, FileService as any);
      };

      beforeEach(() => {
        (common as any).configOverrides.STORAGE_VERSIONS_ENABLED = true;
        filesModel({
          // The public view of the cms-api sample: read only
          public: {
            read: { omit: ['seo'], audit: false },
            write: { pick: [] }
          },
          editor: { write: { pick: ['title', 'cover', 'gallery'] } },
          partial: { write: { pick: ['cover'] } },
          covers: { read: { omit: ['gallery'] } }
        });
      });

      afterEach(() => {
        delete (common as any).configOverrides.STORAGE_VERSIONS_ENABLED;
        jest.clearAllMocks();
      });

      test('registers no file route of a read only public view', async () => {
        app = await server({
          view: 'public',
          actions: ['find', 'query'],
          defaults: { public: true, cache: { ttl: 60_000 } }
        });

        expect(await fileRoutes()).toEqual([false, false, false, false]);
        expect(fileService.saveFiles).not.toHaveBeenCalled();
      });

      test('registers the file routes of the listed actions only', async () => {
        app = await server({ actions: ['crud', 'fileVersions'] });

        expect(await fileRoutes()).toEqual([false, false, true, false]);
      });

      test('finds the resource of a file write under the access of an update', async () => {
        const post = context.resource.services.get('Post') as any;
        post.findForUpdate = jest.fn().mockResolvedValue({ id: 1 });
        app = await server({}, false, false, async (instance) => {
          await instance.register(fastifyMultipart);
          await instance.register(
            resourceRoutes('Post', { actions: ['find', 'files'] })
          );
        });

        expect(await fileRoutes()).toEqual([true, true, true, true]);
        // The upload, the file deletion and the version deletion, the version listing reading only
        expect(post.findForUpdate).toHaveBeenCalledTimes(3);
        expect(post.findForUpdate).toHaveBeenCalledWith(1);
        expect(post.find).toHaveBeenCalledTimes(1);
      });

      test('registers every file route with the files actions', async () => {
        app = await server({ actions: ['find', 'files'] });

        expect(await fileRoutes()).toEqual([true, true, true, true]);
      });

      test('registers the write file routes of a view writing every file field', async () => {
        app = await server({ view: 'editor', actions: ['find', 'files'] });

        expect(await fileRoutes()).toEqual([true, true, true, true]);
      });

      test('registers only the read file routes of a view not writing every file field', async () => {
        app = await server({ view: 'partial', actions: ['find', 'files'] });

        expect(await fileRoutes()).toEqual([false, false, true, false]);
      });

      test('registers no read file route of a view not reading every file field', async () => {
        app = await server({ view: 'covers', actions: ['find', 'files'] });

        expect(await fileRoutes()).toEqual([true, true, false, true]);
      });
    });
  });
});
