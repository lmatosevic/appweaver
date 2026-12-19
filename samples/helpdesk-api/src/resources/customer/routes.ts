import { createRoutes } from '@appweaver/web';
import { Role, staff } from '@/features/access/roles';

// Customers come in with their tickets, the staff keeps their details
export default createRoutes({
  modelName: 'Customer',
  path: '/customers',
  actions: ['crud', 'export'],
  find: {
    roles: staff
  },
  query: {
    roles: staff
  },
  create: {
    roles: staff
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
