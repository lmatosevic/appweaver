import { ResourceId } from '@appweaver/common';
import { currentTenantId } from '@appweaver/core';
import { createPolicy } from '../../../factory/create-policy';
import { hasAllTenantsAccess } from '../../tenant-scope';
import { tenancyConfig } from '../../tenancy-config';

// A user reads the tenant of its call, and every tenant with `allTenantsAccess`. The tenants are written by the
// application's own calls, which skip the policies
export default tenancyConfig.ENABLED
  ? createPolicy({
      modelName: 'Tenant',
      checkAccess: (_user, _resource, action) =>
        action !== 'create' && action !== 'update' && action !== 'delete',
      readRestrictions: () =>
        hasAllTenantsAccess()
          ? {}
          : { id: currentTenantId() ?? { in: [] as ResourceId[] } }
    })
  : undefined;
