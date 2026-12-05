import { createRoutes } from '@appweaver/web';

export default createRoutes({
  modelName: 'Tag',
  path: '/tags',
  actions: ['crud', 'bulkCreate', 'bulkUpdate', 'bulkReplace', 'bulkDelete'],
  find: {
    public: true,
    cache: { ttl: 60_000 }
  },
  query: {
    public: true,
    cache: { ttl: 60_000 },
    method: 'get'
  },
  create: {
    roles: ['Admin', 'User']
  },
  update: {
    roles: ['Admin']
  },
  delete: {
    roles: ['Admin']
  },
  // The bulk routes are registered when listed in the actions.
  // They inherit the config of their single route (update and delete: Admin)
  bulkCreate: {
    roles: ['Admin']
  },
  bulkUpdate: {
    maxItems: 50
  },
  mcp: {
    description: 'The tags of the posts, matched by their slug.',
    actions: ['find', 'query', 'create']
  }
});
