import { createPolicy } from '@appweaver/data';
import { noRecords } from '@/features/access/no-records';
import { can, Permission } from '@/features/access/permissions';

export default createPolicy({
  modelName: 'EmployeeDocument',
  readRestrictions: (user) => {
    if (!user) {
      return noRecords;
    }
    return can(user, Permission.DocumentManage) ? {} : { employeeId: user.id };
  },
  files: {
    file: {
      canAccess: (user, document) =>
        document.employeeId === user?.id || can(user, Permission.DocumentManage)
    }
  }
});
