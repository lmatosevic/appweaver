import { createRoutes } from '@appweaver/web';
import { Role, staff } from '@/features/access/roles';

const staffAndIntegrations = {
  auth: ['jwt' as const, 'apiKey' as const],
  roles: [...staff, Role.Integration]
};

// Threads are long, so they are read page by page with a cursor
export default createRoutes({
  modelName: 'TicketMessage',
  path: '/messages',
  actions: ['crud', 'files'],
  find: staffAndIntegrations,
  query: staffAndIntegrations,
  create: staffAndIntegrations,
  fileUpload: staffAndIntegrations,
  update: {
    roles: staff
  },
  delete: {
    roles: [Role.Admin]
  }
});
