import { createRoutes } from '@appweaver/web';

export default createRoutes({
  modelName: 'Post',
  path: '/posts',
  actions: ['crud', 'files', 'aggregate', 'export'],
  find: {
    public: true,
    cache: { ttl: 60_000 }
  },
  query: {
    public: true,
    cache: { ttl: 60_000 }
  },
  aggregate: {
    roles: ['Admin'],
    method: 'get-post'
  },
  create: {
    roles: ['Admin', 'User']
  },
  update: {
    roles: ['Admin', 'User']
  },
  delete: {
    roles: ['Admin']
  },
  export: {
    roles: ['Admin']
  },
  fileUpload: {
    roles: ['Admin', 'User']
  },
  fileDelete: {
    roles: ['Admin', 'User'],
    recaptcha: true,
    recaptchaAction: 'delete-post-file'
  },
  // The tools of the AI agents, with the access of the routes above: anyone
  // signed in reads, authors write, only admins aggregate
  mcp: {
    description:
      'The blog posts, each in a category, with tags, written as a Draft and then Published or Archived.',
    actions: ['find', 'query', 'aggregate', 'create', 'update'],
    exclude: ['seo'],
    maxLimit: 20
  }
});

// The public site reads the posts through their public view, cached for everyone
export const publicPostRoutes = createRoutes({
  modelName: 'Post',
  view: 'public',
  actions: ['find', 'query'],
  defaults: {
    public: true,
    cache: { ttl: 60_000 }
  }
});
