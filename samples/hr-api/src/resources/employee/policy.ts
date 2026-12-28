import { ErrorCode, ResourceError } from '@appweaver/common';
import { createPolicy } from '@appweaver/data';
import { holdsAccount, holdsRoles } from '@/features/access/grants';
import { noRecords } from '@/features/access/no-records';
import { can, Permission } from '@/features/access/permissions';

// The fields shaping the organization, changed by HR only
const managedFields = [
  'roles',
  'department',
  'position',
  'manager',
  'employmentType',
  'status',
  'hireDate',
  'enabled'
];

// The fields giving or taking an account, changed by HR only below their own permissions
const accountFields = ['roles', 'email', 'password', 'enabled', 'status'];

const forbidden = (detail: string, action: string) =>
  new ResourceError(ErrorCode.ResourceForbidden, detail, {
    model: 'Employee',
    action
  });

export default createPolicy({
  modelName: 'Employee',
  // The directory is open to every employee, never to an anonymous request
  readRestrictions: (user) => (user ? {} : noRecords),
  writeRestrictions: async (user, data, action) => {
    if (user && can(user, Permission.EmployeeManage)) {
      if (data.roles != null && !(await holdsRoles(user, data.roles))) {
        throw forbidden(
          'A role is granted only by someone holding its permissions',
          action
        );
      }
      if (
        action === 'update' &&
        accountFields.some((field) => data[field] !== undefined) &&
        !(await holdsAccount(user, data.id))
      ) {
        throw forbidden(
          'An account is managed only by someone holding its permissions',
          action
        );
      }
      return null;
    }

    if (!user || data.id !== user.id) {
      throw forbidden('Only the own profile can be changed', action);
    }

    const changed = managedFields.filter((field) => data[field] !== undefined);
    if (changed.length > 0) {
      throw forbidden(`Only HR can change: ${changed.join(', ')}`, action);
    }

    return null;
  },
  checkAccess: async (user, employee, action) =>
    action !== 'delete' || (!!user && (await holdsAccount(user, employee.id))),
  files: {
    avatar: {
      canCreate: (user, employee) =>
        employee.id === user?.id || can(user, Permission.EmployeeManage),
      canDelete: (user, employee) =>
        employee.id === user?.id || can(user, Permission.EmployeeManage)
    }
  }
});
