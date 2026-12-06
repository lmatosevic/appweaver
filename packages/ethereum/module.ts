import { BlockchainDriver } from '@appweaver/blockchain';
import { defineModule } from '@appweaver/common';

/** The `ethereum` driver of the blockchain networks, for Ethereum and every EVM chain, on viem. */
export default defineModule({
  name: '@appweaver/ethereum',
  requires: ['@appweaver/blockchain'],
  providers: [
    {
      contract: BlockchainDriver,
      name: 'ethereum',
      load: () => import('./ethereum-driver')
    }
  ]
});
