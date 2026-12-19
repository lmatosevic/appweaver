import { createService } from '../../../factory/create-service';
import { tenancyConfig } from '../../tenancy-config';

// The service the application creates and reads the tenants with, its hooks added with `extendService`
export default tenancyConfig.ENABLED
  ? createService({ modelName: 'Tenant' })
  : undefined;
