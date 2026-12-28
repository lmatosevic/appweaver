import { createRoutes } from '@appweaver/web';

export default createRoutes({
  modelName: 'Category',
  path: '/categories',
  actions: ['query'],
  query: { public: true }
});
