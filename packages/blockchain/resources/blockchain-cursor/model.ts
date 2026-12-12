import { createModel } from '@appweaver/data';
import { audit, network } from '../model-util';

// The last block a listener read the events of, where it continues after a restart
export default createModel({
  name: 'BlockchainCursor',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    network,
    listener: { type: 'string', maxLength: 255 },
    blockNumber: { type: 'bigInt' }
  },
  unique: [['network', 'listener']]
});
