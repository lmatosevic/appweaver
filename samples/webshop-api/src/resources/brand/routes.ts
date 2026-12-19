import { createRoutes } from '@appweaver/web';
import { Role } from '@/features/access/roles';

export default createRoutes({
  modelName: 'Brand',
  path: '/brands',
  actions: ['crud', 'files'],
  find: {
    public: true,
    cache: { ttl: 3_600_000 }
  },
  query: {
    public: true,
    cache: { ttl: 3_600_000 }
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
  fileUpload: {
    roles: [Role.Admin]
  },
  fileDelete: {
    roles: [Role.Admin]
  }
});
