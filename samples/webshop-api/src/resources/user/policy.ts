import { ErrorCode, ResourceError } from '@appweaver/common';
import { createPolicy, hasRole, hasRoles } from '@appweaver/data';
import { noRecords } from '@/features/access/no-records';
import { Role } from '@/features/access/roles';

export default createPolicy({
  modelName: 'User',
  // The staff and the warehouse see the customers, anyone else their own account
  readRestrictions: (user) => {
    if (!user) {
      return noRecords;
    }
    return hasRoles(user, [Role.Admin, Role.Fulfillment])
      ? {}
      : { id: user.id };
  },
  writeRestrictions: (user, data, action) => {
    if (user && hasRole(user, Role.Admin)) {
      return null;
    }

    if (!user || data.id !== user.id) {
      throw new ResourceError(
        ErrorCode.ResourceForbidden,
        'Only the own profile can be changed',
        { model: 'User', action }
      );
    }
    if (data.roles !== undefined || data.enabled !== undefined) {
      throw new ResourceError(
        ErrorCode.ResourceForbidden,
        'Roles are assigned by an admin',
        { model: 'User', action }
      );
    }

    return null;
  }
});
