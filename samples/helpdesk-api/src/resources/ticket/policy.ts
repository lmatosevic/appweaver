import { createPolicy, hasRoles } from '@appweaver/data';
import { noRecords } from '@/features/access/no-records';
import { staff } from '@/features/access/roles';

export default createPolicy({
  modelName: 'Ticket',
  // An integration sees the tickets it opened, the staff sees them all
  readRestrictions: (user) => {
    if (!user) {
      return noRecords;
    }
    return hasRoles(user, staff) ? {} : { createdById: user.id };
  }
});
