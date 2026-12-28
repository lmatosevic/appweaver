import { createPolicy, hasRole } from '@appweaver/data';

export default createPolicy({
  modelName: 'Comment',
  // The comments waiting for the moderation and the spam are read by an admin
  // only, through a post and its filters too
  readRestrictions: (user) =>
    user && hasRole(user, 'Admin') ? null : { status: 'Approved' }
});
