import { createPolicy, hasRole } from '@appweaver/data';

export default createPolicy({
  modelName: 'User',
  // The file routes change a user under the restrictions of an update, so a
  // user other than an admin changes the avatar of their own account only
  readRestrictions: (user, _resource, action) =>
    user && action === 'update' && !hasRole(user, 'Admin')
      ? { id: user.id }
      : null,
  // Shown next to the byline on the public site
  files: {
    avatar: {
      accessType: 'public'
    }
  }
});
