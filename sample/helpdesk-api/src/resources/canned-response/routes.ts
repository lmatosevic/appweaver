import { createRoutes } from '@appweaver/web';
import { staff } from '@/features/access/roles';

export default createRoutes({
  modelName: 'CannedResponse',
  path: '/canned-responses',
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
    roles: staff
  }
});
