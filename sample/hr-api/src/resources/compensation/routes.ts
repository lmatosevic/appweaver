import { createRoutes } from '@appweaver/web';
import { Permission } from '@/features/access/permissions';

// Employees read their own pay history, the policy hides everyone else's
export default createRoutes({
  modelName: 'Compensation',
  path: '/compensations',
  actions: ['crud', 'aggregate', 'export'],
  aggregate: {
    permissions: [Permission.PayrollRead]
  },
  create: {
    permissions: [Permission.PayrollWrite]
  },
  update: {
    permissions: [Permission.PayrollWrite]
  },
  delete: {
    permissions: [Permission.PayrollWrite]
  },
  export: {
    permissions: [Permission.PayrollRead]
  }
});
