import { createRoutes } from '@appweaver/web';
import { Role } from '@/features/access/roles';

export default createRoutes({
  modelName: 'Review',
  path: '/reviews',
  actions: ['crud', 'aggregate', 'export'],
  find: {
    public: true
  },
  query: {
    public: true,
    cache: { ttl: 60_000 }
  },
  // The rating summary of a product page
  aggregate: {
    public: true,
    cache: { ttl: 60_000 }
  },
  create: {
    rateLimit: { max: 10, timeWindow: '1 hour' }
  },
  export: {
    roles: [Role.Admin]
  }
});
