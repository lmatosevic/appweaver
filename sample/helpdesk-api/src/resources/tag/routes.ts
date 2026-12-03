import { createRoutes } from '@appweaver/web';
import { Role, staff } from '@/features/access/roles';

// Mostly created on the fly with the tickets, see the ticket model
export default createRoutes({
  modelName: 'Tag',
  path: '/tags',
  actions: ['crud'],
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
  }
});
