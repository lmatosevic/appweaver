import { createRoutes } from '@appweaver/web';

export default createRoutes({
  modelName: 'Category',
  path: '/categories',
  actions: ['crud', 'export'],
  // The cache options apply only to the read routes
  defaults: {
    roles: ['Admin'],
    cache: { ttl: 60_000 }
  },
  find: {
    public: true
  },
  query: {
    public: true
  },
  mcp: {
    description: 'The category tree of the posts.',
    actions: ['find', 'query']
  }
});
