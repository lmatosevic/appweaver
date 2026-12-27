import { createPolicy } from '@appweaver/data';
import { noRecords } from '@/features/access/no-records';
import { can, Permission } from '@/features/access/permissions';

export default createPolicy({
  modelName: 'Compensation',
  readRestrictions: (user) => {
    if (!user) {
      return noRecords;
    }
    return can(user, Permission.PayrollRead) ? {} : { employeeId: user.id };
  }
});
