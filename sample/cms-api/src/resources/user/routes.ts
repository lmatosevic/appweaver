import { createRoutes } from '@appweaver/web';

// Anyone signed in reads the users (the authors), only an admin manages them:
// the roles, the passwords and the accounts. A user changes their own profile
// through the account routes, and their own avatar here
export default createRoutes({
  modelName: 'User',
  actions: ['crud', 'files', 'aggregate', 'export'],
  find: {
    cache: { ttl: 30000 }
  },
  query: {
    cache: true,
    method: 'get-post'
  },
  create: {
    roles: ['Admin']
  },
  update: {
    roles: ['Admin']
  },
  delete: {
    roles: ['Admin']
  },
  aggregate: {
    roles: ['Admin']
  },
  export: {
    roles: ['Admin']
  },
  fileUpload: {
    roles: ['Admin', 'User']
  },
  fileDelete: {
    roles: ['Admin', 'User']
  }
});
