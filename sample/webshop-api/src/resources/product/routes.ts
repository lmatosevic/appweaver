import { createRoutes } from '@appweaver/web';
import { Role } from '@/features/access/roles';

// The storefront reads the catalog without an account, admins run it
export default createRoutes({
  modelName: 'Product',
  path: '/products',
  actions: ['crud', 'files', 'series', 'aggregate', 'export'],
  find: {
    public: true,
    cache: { ttl: 60_000 }
  },
  query: {
    public: true,
    cache: { ttl: 60_000 }
  },
  aggregate: {
    roles: [Role.Admin]
  },
  create: {
    roles: [Role.Admin]
  },
  update: {
    roles: [Role.Admin]
  },
  delete: {
    roles: [Role.Admin]
  },
  export: {
    roles: [Role.Admin]
  },
  fileUpload: {
    roles: [Role.Admin]
  },
  fileDelete: {
    roles: [Role.Admin]
  },
  // The sales and stock analytics of the admins, the history of a price
  // imported from another shop, and its removal
  seriesQuery: {
    roles: [Role.Admin]
  },
  seriesWrite: {
    roles: [Role.Admin]
  },
  seriesDelete: {
    roles: [Role.Admin]
  }
});
