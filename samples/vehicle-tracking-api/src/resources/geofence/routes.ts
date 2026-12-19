import { createRoutes } from '@appweaver/web';
import { Role } from '@/features/access/roles';

export default createRoutes({
  modelName: 'Geofence',
  path: '/geofences',
  actions: ['crud'],
  find: {
    roles: [Role.Admin, Role.Dispatcher, Role.Driver]
  },
  query: {
    roles: [Role.Admin, Role.Dispatcher, Role.Driver]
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
