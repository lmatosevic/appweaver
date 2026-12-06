import { createService } from '../../../factory/create-service';
import { usesConnectedAccounts } from '../../helper';

export default usesConnectedAccounts()
  ? createService({ modelName: 'ConnectedAccount' })
  : undefined;
