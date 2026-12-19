import { createRoutes } from '@appweaver/web';
import { Role, staff } from '@/features/access/roles';

// The staff sees the directory, agents edit their own profile (see the policy)
export default createRoutes({
  modelName: 'User',
  path: '/users',
  actions: ['crud', 'export'],
  find: {
    roles: staff
  },
  query: {
    roles: staff
  },
  create: {
    roles: [Role.Admin]
  },
  update: {
    roles: staff
  },
  delete: {
    roles: [Role.Admin]
  },
  export: {
    roles: [Role.Admin]
  }
});
