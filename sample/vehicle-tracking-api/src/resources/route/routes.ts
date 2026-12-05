import { createRoutes } from '@appweaver/web';
import { Role } from '@/features/access/roles';

export default createRoutes({
  modelName: 'Route',
  path: '/routes',
  actions: ['crud'],
  find: {
    roles: [Role.Admin, Role.Dispatcher, Role.Driver]
  },
  query: {
    roles: [Role.Admin, Role.Dispatcher, Role.Driver]
  },
  create: {
    roles: [Role.Admin, Role.Dispatcher]
  },
  update: {
    roles: [Role.Admin, Role.Dispatcher]
  },
  delete: {
    roles: [Role.Admin]
  }
});
