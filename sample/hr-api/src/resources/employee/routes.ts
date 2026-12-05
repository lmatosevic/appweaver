import { createRoutes } from '@appweaver/web';
import { Permission } from '@/features/access/permissions';

// The directory is open to every employee, the policy decides who may change
// which profile
export default createRoutes({
  modelName: 'Employee',
  path: '/employees',
  actions: ['crud', 'files', 'aggregate', 'export'],
  query: {
    cache: { ttl: 30_000 }
  },
  aggregate: {
    permissions: [Permission.EmployeeManage]
  },
  create: {
    permissions: [Permission.EmployeeManage]
  },
  delete: {
    permissions: [Permission.EmployeeManage]
  },
  export: {
    permissions: [Permission.EmployeeManage]
  }
});
