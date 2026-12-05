import { createRoutes } from '@appweaver/web';
import { catalogEditors } from '@/features/access/roles';

export default createRoutes({
  modelName: 'Person',
  path: '/people',
  actions: ['crud', 'export'],
  find: {
    public: true,
    cacheTTL: 600_000
  },
  query: {
    public: true,
    cacheTTL: 600_000
  },
  create: {
    roles: catalogEditors
  },
  update: {
    roles: catalogEditors
  },
  delete: {
    roles: catalogEditors
  },
  export: {
    roles: catalogEditors
  },
  fileUpload: {
    roles: catalogEditors
  },
  fileDelete: {
    roles: catalogEditors
  }
});
