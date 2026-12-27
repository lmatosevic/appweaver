import { AuthUser } from '@appweaver/common';
import { noRecords } from './no-records';
import { can, Permission } from './permissions';

/**
 * The read filter of the records owned by an employee through the `employee`
 * relation: leave managers see everyone's, approvers their own and those of
 * their direct reports, anyone else only their own.
 */
export function teamRestriction(user: AuthUser | null): object {
  if (!user) {
    return noRecords;
  }

  if (can(user, Permission.LeaveManage)) {
    return {};
  }

  if (can(user, Permission.LeaveApprove)) {
    return {
      OR: [{ employeeId: user.id }, { employee: { managerId: user.id } }]
    };
  }

  return { employeeId: user.id };
}
