import { createPolicy } from '../../../factory/create-policy';
import { tenancyConfig } from '../../tenancy-config';

// A user reads the tenant it belongs to. The tenants are written by the application's own calls, which skip the policies
export default tenancyConfig.ENABLED
  ? createPolicy({
      modelName: 'Tenant',
      checkAccess: (_user, _resource, action) =>
        action !== 'create' && action !== 'update' && action !== 'delete',
      readRestrictions: (user) => ({
        id: user?.tenantId ?? { in: [] as number[] }
      })
    })
  : undefined;
