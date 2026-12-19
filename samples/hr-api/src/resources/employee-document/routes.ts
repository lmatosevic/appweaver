import { createRoutes } from '@appweaver/web';
import { Permission } from '@/features/access/permissions';

// Employees read their own documents, only HR files them
export default createRoutes({
  modelName: 'EmployeeDocument',
  path: '/documents',
  actions: ['crud', 'files'],
  create: {
    permissions: [Permission.DocumentManage]
  },
  update: {
    permissions: [Permission.DocumentManage]
  },
  delete: {
    permissions: [Permission.DocumentManage]
  },
  fileUpload: {
    permissions: [Permission.DocumentManage]
  },
  fileDelete: {
    permissions: [Permission.DocumentManage]
  }
});
