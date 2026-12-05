import { createRoutes } from '@appweaver/web';
import { Permission } from '@/features/access/permissions';

export default createRoutes({
  modelName: 'Position',
  path: '/positions',
  actions: ['crud', 'aggregate', 'export'],
  find: {
    cacheTTL: 300_000
  },
  query: {
    cacheTTL: 300_000
  },
  aggregate: {
    permissions: [Permission.PayrollRead]
  },
  create: {
    permissions: [Permission.EmployeeManage]
  },
  update: {
    permissions: [Permission.EmployeeManage]
  },
  delete: {
    permissions: [Permission.EmployeeManage]
  },
  export: {
    permissions: [Permission.EmployeeManage]
  }
});
