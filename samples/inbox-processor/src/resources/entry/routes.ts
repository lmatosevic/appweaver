import { createRoutes } from '@appweaver/web';

// Anyone reads the entries, they are written only through the inbox
export default createRoutes({
  modelName: 'Entry',
  actions: ['find', 'query', 'aggregate', 'delete', 'export'],
  find: {
    public: true
  },
  query: {
    public: true
  },
  aggregate: {
    public: true
  },
  delete: {
    roles: ['Admin']
  },
  export: {
    roles: ['Admin']
  }
});
