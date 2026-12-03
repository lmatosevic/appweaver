import { createRoutes } from '@appweaver/web';

// The history of a record, queried by its `model` and `resourceId`, each change with its request
export default createRoutes({
  modelName: 'AuditChange',
  actions: ['find', 'query'],
  defaults: {
    roles: ['Admin'],
    audit: false
  }
});
