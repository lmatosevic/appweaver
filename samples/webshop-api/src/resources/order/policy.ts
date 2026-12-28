import { createPolicy, hasRoles } from '@appweaver/data';
import { noRecords } from '@/features/access/no-records';
import { Role } from '@/features/access/roles';

export default createPolicy({
  modelName: 'Order',
  // Customers see their own orders, the staff and the warehouse all of them
  readRestrictions: (user) => {
    if (!user) {
      return noRecords;
    }
    return hasRoles(user, [Role.Admin, Role.Fulfillment])
      ? {}
      : { customerId: user.id };
  }
});
