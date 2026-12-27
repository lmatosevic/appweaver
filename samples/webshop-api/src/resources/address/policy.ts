import { createPolicy } from '@appweaver/data';
import { noRecords } from '@/features/access/no-records';

export default createPolicy({
  modelName: 'Address',
  readRestrictions: (user) => (user ? { userId: user.id } : noRecords),
  writeRestrictions: (user, _, action) =>
    user && action === 'create' ? { user: user.id } : null
});
