import { createRoutes } from '@appweaver/web';
import { Role } from '@/features/access/roles';

// Orders are placed through /checkout and moved along by the workflow routes
// (see the orders feature), customers read their own
export default createRoutes({
  modelName: 'Order',
  path: '/orders',
  actions: ['find', 'query', 'aggregate', 'update', 'replace', 'export'],
  find: {
    auth: ['jwt', 'apiKey']
  },
  query: {
    auth: ['jwt', 'apiKey']
  },
  // Sales reports, i.e. the revenue per day
  aggregate: {
    roles: [Role.Admin]
  },
  update: {
    roles: [Role.Admin]
  },
  export: {
    roles: [Role.Admin]
  }
});
