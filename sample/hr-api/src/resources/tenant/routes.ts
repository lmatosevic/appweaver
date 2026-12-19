import { createRoutes } from '@appweaver/web';

// The policy of the framework lets an employee read the company they belong to, and nobody write one: the companies
// are opened by `weaver run company:create`
export default createRoutes({
  modelName: 'Tenant',
  path: '/companies',
  actions: ['find', 'query'],
  find: {
    cache: { ttl: 300_000 }
  }
});
