import { ResourceRoutesConfig } from '@appweaver/common';
import {
  buildRoutesReport,
  formatRoutesReport,
  ServerRoute
} from '../../routes/routes-report';

const route = (
  method: string,
  url: string,
  config: Record<string, unknown> = {}
): ServerRoute => ({ method, url, config });

const post = (action: string, config: Record<string, unknown> = {}) => ({
  resourceModelName: 'Post',
  resourceRouteName: action,
  ...config
});

describe('routes-report', () => {
  const routes = [
    route(
      'GET',
      '/api/posts/:id',
      post('find', { public: true, cacheTTL: 60_000 })
    ),
    route('POST', '/api/posts/query', post('query', { cache: true })),
    route(
      'DELETE',
      '/api/posts/:id',
      post('delete', { roles: ['Admin'], permissions: ['post:delete'] })
    ),
    route('POST', '/api/tags', {
      resourceModelName: 'Tag',
      resourceRouteName: 'create',
      auth: ['apiKey'],
      cache: false
    }),
    route('GET', '/api/health')
  ];
  const resources = new Map<string, ResourceRoutesConfig>([
    [
      'Post',
      {
        modelName: 'Post',
        find: { roles: ['Reader'] },
        events: {
          roles: ['Editor'],
          actions: ['create', { action: 'delete', public: true }]
        },
        mcp: {
          actions: ['find', { action: 'update', permissions: ['post:edit'] }]
        }
      }
    ],
    [
      'Tag',
      {
        modelName: 'Tag',
        defaults: { public: true },
        events: { actions: ['update'] },
        mcp: { actions: ['query'] }
      }
    ]
  ]);

  describe('buildRoutesReport', () => {
    test('groups the routes, events and tools by model, the other routes last', () => {
      const report = buildRoutesReport(routes, resources);

      expect(report.map((group) => group.model)).toEqual([
        'Post',
        'Tag',
        undefined
      ]);
      expect(report[0].lines).toEqual([
        {
          kind: 'route',
          method: 'GET',
          name: '/api/posts/:id',
          action: 'find',
          access: 'public',
          cacheTtl: 60_000
        },
        {
          kind: 'route',
          method: 'POST',
          name: '/api/posts/query',
          action: 'query',
          access: 'authenticated',
          cacheTtl: 0
        },
        {
          kind: 'route',
          method: 'DELETE',
          name: '/api/posts/:id',
          action: 'delete',
          access: 'roles Admin permissions post:delete',
          cacheTtl: undefined
        },
        {
          kind: 'event',
          method: 'event',
          name: 'resource:Post.create',
          action: 'create',
          access: 'roles Editor'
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
          name: 'post_update',
          action: 'update',
          access: 'permissions post:edit'
        }
      ]);
      expect(report[1].lines.map((line) => [line.name, line.access])).toEqual([
        ['/api/tags', 'auth apiKey'],
        ['resource:Tag.update', 'public'],
        ['tag_query', 'public']
      ]);
      expect(report[2].lines[0].action).toBeUndefined();
    });

    test('reports one model alone, by its name in any case', () => {
      const report = buildRoutesReport(routes, resources, 'tag');

      expect(report.map((group) => group.model)).toEqual(['Tag']);
    });
  });

  describe('formatRoutesReport', () => {
    test('writes a section of aligned columns per model', () => {
      const text = formatRoutesReport(
        buildRoutesReport(routes.slice(0, 2), new Map())
      );

      expect(text).toBe(
        [
          'Post',
          '  GET   /api/posts/:id    find   public         cache 60000 ms',
          '  POST  /api/posts/query  query  authenticated  cache 0 ms'
        ].join('\n')
      );
      expect(
        formatRoutesReport(buildRoutesReport([routes[4]], new Map()))
      ).toBe('Other routes\n  GET  /api/health    authenticated');
    });
  });
});
