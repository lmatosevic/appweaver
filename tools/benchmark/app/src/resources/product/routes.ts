import { createRoutes } from '@appweaver/web';

// The reads are public like those of a storefront, or need an account with BENCHMARK_PUBLIC_READS=false, so the cost
// of each authentication method is measured on the same route
const isPublic = process.env.BENCHMARK_PUBLIC_READS !== 'false';
// Only the suite of the response cache turns it on, so every other read reaches the database
const cache =
  process.env.BENCHMARK_ROUTE_CACHE === 'true' ? { ttl: 60_000 } : false;

export default createRoutes({
  modelName: 'Product',
  path: '/products',
  actions: ['crud', 'aggregate', 'bulkCreate'],
  find: { public: isPublic, cache },
  query: { public: isPublic, cache },
  aggregate: { roles: ['Admin'] },
  create: { roles: ['Admin'] },
  update: { roles: ['Admin'] },
  delete: { roles: ['Admin'] }
});
