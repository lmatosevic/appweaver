import { Database, defineModule } from '@appweaver/common';
import {
  blockchainAuthConfig,
  blockchainConfig,
  blockchainEventsConfig,
  blockchainTransactionsConfig
} from './config';

/**
 * The blockchain integration: the networks, wallets and contracts of the `blockchain` config, `BlockchainService`
 * with its transfers, contract calls and signatures, and the built-in `mock` network. The drivers of the networks
 * are the `BlockchainDriver` providers of the driver modules, i.e. `ethereum` of `@appweaver/ethereum` for every EVM
 * chain. With `@appweaver/data` the sent transactions and the contract events are stored and followed, with
 * `@appweaver/web` a user signs in with a wallet.
 */
export default defineModule({
  name: '@appweaver/blockchain',
  config: [
    blockchainConfig,
    blockchainTransactionsConfig,
    blockchainEventsConfig,
    blockchainAuthConfig
  ],
  loggers: ['blockchain'],
  services: [
    // Defined with a database only, storing the sent transactions and the contract events
    {
      load: () => import('./tracking/blockchain-tracking'),
      requires: [Database]
    },
    // The wallets the wallet sign-in links to the users
    {
      load: () => import('./auth/wallet-accounts'),
      requires: [Database]
    },
    { load: () => import('./service/blockchain-service') }
  ],
  setup: async () =>
    (
      await import('./maintenance/blockchain-maintenance-jobs')
    ).defineBlockchainMaintenanceJobs(),
  // The models of a feature that is off get no tables
  resources: async () => ({
    ...(blockchainTransactionsConfig.ENABLED
      ? await import('./resources/transactions')
      : {}),
    ...(blockchainEventsConfig.ENABLED
      ? await import('./resources/events')
      : {})
  }),
  web: async () =>
    (await import('./web/wallet-auth-routes')).registerBlockchainRoutes()
});
