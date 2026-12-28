import { createPolicy } from '@appweaver/data';
import { noRecords } from '@/features/access/no-records';

export default createPolicy({
  modelName: 'WatchlistEntry',
  // A watchlist is private, from the visitors of the public movies too
  readRestrictions: (user) => (user ? { userId: user.id } : noRecords),
  writeRestrictions: (user, _, action) =>
    user && action === 'create' ? { user: user.id } : null
});
