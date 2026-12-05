import { createRoutes } from '@appweaver/web';

// The requests of the API, each found with its changes, read by the admins only
export default createRoutes({
  modelName: 'AuditLog',
  actions: ['find', 'query', 'aggregate'],
  defaults: {
    roles: ['Admin'],
    // Reading the audit log is not recorded in it
    audit: false
  }
});
