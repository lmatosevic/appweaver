import { ResourceRoutesConfig } from '@appweaver/common';
import { routeAccess } from '@appweaver/web';
import {
  buildRoutesReport,
  formatRoutesReport,
  RoutesGroup,
  RoutesReportOptions,
  ServerRoute
} from '../../routes/routes-report';

const route = (
  method: string,
  url: string,
  config: Record<string, unknown> = {},
  security?: unknown[]
): ServerRoute => ({ method, url, config, security });

const post = (action: string, config: Record<string, unknown> = {}) => ({
  resourceModelName: 'Post',
  resourceRouteName: action,
  ...config
});

const group = (prefix: string, config: ResourceRoutesConfig): RoutesGroup => ({
  prefix,
  config
});

const options: RoutesReportOptions = {
  routeAccess,
  cacheEnabled: true,
  defaultCacheTtl: 5000
};

describe('routes-report', () => {
  // The config of every route as the server registered it, resolved from its routes config
  const routes = [
    route(
      'GET',
      '/api/posts/:id',
      post('find', { public: true, cache: { ttl: 60_000, modelName: 'Post' } })
    ),
    route(
      'POST',
      '/api/posts/query',
      post('query', { roles: ['Reader'], cache: { modelName: 'Post' } })
    ),
    route(
      'DELETE',
      '/api/posts/:id',
      post('delete', { roles: ['Admin'], permissions: ['post:delete'] })
    ),
    route(
      'GET',
      '/api/public/posts/:id',
      post('find', {
        public: true,
        cache: { ttl: 30_000, scope: 'shared', modelName: 'Post' }
      })
    ),
    route('POST', '/api/tags', {
      resourceModelName: 'Tag',
      resourceRouteName: 'create',
      auth: ['apiKey']
    }),
    route('GET', '/api/health', {}, []),
    route('POST', '/api/reports', {}, [{ bearer: [] }]),
    route('GET', '/api/legacy')
  ];
  const groups = [
    group('/api/tags', {
      modelName: 'tag',
      defaults: { public: true },
      create: { auth: ['apiKey'] },
      events: { actions: ['update'] },
      mcp: { actions: ['query'] }
    }),
    group('/api/public/posts', {
      modelName: 'Post',
      view: 'public',
      actions: ['find'],
      defaults: { public: true }
    }),
    group('/api/posts', {
      modelName: 'Post',
      // The access of the find route is resolved from the defaults, which a find without access options inherits
      defaults: { roles: ['Reader'] },
      find: { cache: true },
      update: { roles: ['Editor'] },
      events: {
        actions: ['create', { action: 'delete', public: true }]
      },
      mcp: {
        actions: [
          'find',
          'query',
          'update',
          { action: 'delete', permissions: ['post:edit'] }
        ]
      }
    })
  ];

  describe('buildRoutesReport', () => {
    test('groups the routes, events and tools by model and view, the other routes last', () => {
      const report = buildRoutesReport(routes, groups, options);

      expect(report.map((entry) => [entry.model, entry.view])).toEqual([
        ['Post', undefined],
        ['Post', 'public'],
        ['Tag', undefined],
        [undefined, undefined]
      ]);
      expect(report[0].lines).toEqual([
        {
          kind: 'route',
          method: 'GET',
          name: '/api/posts/:id',
          action: 'find',
          access: 'public',
          cache: { ttl: 60_000, scope: 'public' }
        },
        {
          kind: 'route',
          method: 'POST',
          name: '/api/posts/query',
          action: 'query',
          access: 'roles Reader',
          cache: { ttl: 5000, scope: 'user' }
        },
        {
          kind: 'route',
          method: 'DELETE',
          name: '/api/posts/:id',
          action: 'delete',
          access: 'roles Admin permissions post:delete',
          cache: undefined
        },
        {
          kind: 'event',
          method: 'event',
          name: 'resource:Post.create',
          action: 'create',
          access: 'roles Reader'
        },
        {
          kind: 'event',
          method: 'event',
          name: 'resource:Post.delete',
          action: 'delete',
          access: 'public'
        },
        {
          kind: 'tool',
          method: 'tool',
          name: 'post_find',
          action: 'find',
          access: 'roles Reader'
        },
        {
          kind: 'tool',
          method: 'tool',
          name: 'post_query',
          action: 'query',
          access: 'roles Reader'
        },
        {
          kind: 'tool',
          method: 'tool',
          name: 'post_update',
          action: 'update',
          access: 'roles Editor'
        },
        {
          kind: 'tool',
          method: 'tool',
          name: 'post_delete',
          action: 'delete',
          access: 'permissions post:edit'
        }
      ]);
      expect(report[1].lines).toEqual([
        {
          kind: 'route',
          method: 'GET',
          name: '/api/public/posts/:id',
          action: 'find',
          access: 'public',
          cache: { ttl: 30_000, scope: 'shared' }
        }
      ]);
      expect(report[2].lines.map((line) => [line.name, line.access])).toEqual([
        ['/api/tags', 'auth apiKey'],
        ['resource:Tag.update', 'public'],
        ['tag_query', 'public']
      ]);
      expect(
        report[3].lines.map((line) => [line.name, line.action, line.access])
      ).toEqual([
        ['/api/health', undefined, 'public'],
        ['/api/reports', undefined, 'authenticated'],
        ['/api/legacy', undefined, '-']
      ]);
    });

    test('groups the routes of a model without resource routes by its name', () => {
      const report = buildRoutesReport([routes[0]], [], options);

      expect(report).toEqual([
        { model: 'Post', view: undefined, lines: [expect.any(Object)] }
      ]);
    });

    test('reports one model alone, by its name in any case', () => {
      const report = buildRoutesReport(routes, groups, {
        ...options,
        model: 'tag'
      });

      expect(report.map((entry) => entry.model)).toEqual(['Tag']);
    });

    test('reports no cache when the cache is disabled, its ttl is not positive or its method is not cached', () => {
      const cached = (method: string, cache: unknown) =>
        route(method, '/api/posts', post('query', { cache }));
      const caches = (cacheEnabled: boolean, ...lines: ServerRoute[]) =>
        buildRoutesReport(lines, [], { ...options, cacheEnabled })[0].lines.map(
          (line) => line.cache
        );

      expect(caches(false, cached('GET', true))).toEqual([undefined]);
      expect(
        caches(
          true,
          cached('GET', { ttl: 0 }),
          cached('PUT', true),
          cached('GET', false),
          cached('POST', true)
        )
      ).toEqual([
        undefined,
        undefined,
        undefined,
        { ttl: 5000, scope: 'user' }
      ]);
    });
  });

  describe('formatRoutesReport', () => {
    test('writes a section of aligned columns per model and view', () => {
      const text = formatRoutesReport(
        buildRoutesReport(
          [routes[0], routes[1], routes[3], routes[5]],
          [
            group('/api/posts', { modelName: 'Post' }),
            group('/api/public/posts', { modelName: 'Post', view: 'public' })
          ],
          options
        )
      );

      expect(text).toBe(
        [
          'Post',
          '  GET   /api/posts/:id    find   public        cache 60000 ms public',
          '  POST  /api/posts/query  query  roles Reader  cache 5000 ms user',
          '',
          'Post (view public)',
          '  GET  /api/public/posts/:id  find  public  cache 30000 ms shared',
          '',
          'Other routes',
          '  GET  /api/health    public'
        ].join('\n')
      );
    });
  });
});
