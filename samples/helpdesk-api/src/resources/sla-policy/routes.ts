import { createRoutes } from '@appweaver/web';
import { Role, staff } from '@/features/access/roles';

export default createRoutes({
  modelName: 'SlaPolicy',
  path: '/sla-policies',
  actions: ['crud'],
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
    roles: [Role.Admin]
  },
  delete: {
    roles: [Role.Admin]
  }
});
