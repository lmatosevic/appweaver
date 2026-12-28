import { createRoutes } from '@appweaver/web';

// The moderation of the admins, with the emails of the guests and the comments
// waiting for it. Anyone comments, and reads the approved ones below
export default createRoutes({
  modelName: 'Comment',
  path: '/comments',
  actions: ['crud', 'files', 'export'],
  defaults: {
    roles: ['Admin']
  },
  // Open to readers who are not signed in, so rate limited by IP
  create: {
    public: true,
    rateLimit: {
      max: 5,
      timeWindow: '1 minute'
    }
  },
  // An agent of an admin moderates the comments, never seeing the email of a guest
  mcp: {
    description:
      'The comments of the readers on the posts, Pending until approved or marked as Spam.',
    actions: [
      'find',
      'query',
      {
        action: 'update',
        description: 'Moderates a comment: sets its status to Approved or Spam.'
      }
    ],
    exclude: ['guestEmail']
  }
});

// The public site reads the approved comments through their public view
export const publicCommentRoutes = createRoutes({
  modelName: 'Comment',
  view: 'public',
  actions: ['find', 'query'],
  defaults: {
    public: true
  },
  mcp: {
    description: 'The approved comments of the readers on the posts.',
    actions: ['find', 'query']
  }
});
