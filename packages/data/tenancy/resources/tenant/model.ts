import { createModel } from '../../../factory/create-model';
import { tenancyConfig } from '../../tenancy-config';

// The owner of the records of the models marked with `tenant`, extended by the application with `extendModel`
export default tenancyConfig.ENABLED
  ? createModel({
      name: 'Tenant',
      scalars: {
        name: {
          type: 'string',
          maxLength: 255
        }
      }
    })
  : undefined;
