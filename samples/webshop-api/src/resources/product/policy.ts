import { createPolicy, hasRole } from '@appweaver/data';
import { Role } from '@/features/access/roles';

export default createPolicy({
  modelName: 'Product',
  // Drafts and archived products stay out of the storefront, an admin signed in
  // sees them on its routes too
  readRestrictions: (user) =>
    user && hasRole(user, Role.Admin) ? {} : { status: 'Active' },
  files: {
    images: {
      accessType: 'public'
    }
  }
});
