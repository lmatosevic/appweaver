import { ErrorCode, ResourceError } from '@appweaver/common';
import { createPolicy, hasRole, hasRoles } from '@appweaver/data';
import { noRecords } from '@/features/access/no-records';
import { Role, staff } from '@/features/access/roles';

export default createPolicy({
  modelName: 'User',
  // The staff sees the directory, an integration its own account
  readRestrictions: (user) => {
    if (!user) {
      return noRecords;
    }
    return hasRoles(user, staff) ? {} : { id: user.id };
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
    // Agents set their availability, an admin their team and roles
    if (
      data.roles !== undefined ||
      data.team !== undefined ||
      data.enabled !== undefined
    ) {
      throw new ResourceError(
        ErrorCode.ResourceForbidden,
        'Roles and teams are assigned by an admin',
        { model: 'User', action }
      );
    }

    return null;
  }
});
