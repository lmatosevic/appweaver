import { createRoutes } from '@appweaver/web';
import { Role } from '@/features/access/roles';

// Customers edit their own profile (see the policy), admins manage the accounts
export default createRoutes({
  modelName: 'User',
  path: '/users',
  actions: ['crud', 'aggregate', 'export'],
  find: {
    roles: [Role.Admin]
  },
  query: {
    roles: [Role.Admin]
  },
  aggregate: {
    roles: [Role.Admin]
  },
  create: {
    roles: [Role.Admin]
  },
  delete: {
    roles: [Role.Admin]
  },
  export: {
    roles: [Role.Admin]
  }
});
