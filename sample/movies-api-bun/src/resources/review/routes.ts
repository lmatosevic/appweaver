import { createRoutes } from '@appweaver/web';
import { catalogEditors } from '@/features/access/roles';

// Anyone reads the reviews and their rating statistics, members write them
export default createRoutes({
  modelName: 'Review',
  path: '/reviews',
  actions: ['crud', 'aggregate', 'export'],
  find: {
    public: true
  },
  query: {
    public: true,
    cache: { ttl: 30_000 }
  },
  aggregate: {
    public: true,
    cache: { ttl: 300_000 }
  },
  create: {
    rateLimit: {
      max: 10,
      timeWindow: '1 hour'
    }
  },
  export: {
    roles: catalogEditors
  },
  // A live feed of the new reviews, public like the reviews themselves
  events: {
    actions: ['create'],
    public: true
  }
});
