import { createPolicy, createService } from '@appweaver/data';

export { default as blockchainTransaction } from './blockchain-transaction/model';

// The service the module writes through, the records read by the application with it
export const blockchainTransactionService = createService({
  modelName: 'BlockchainTransaction'
});

/** The transactions are written by the module only, and read by the code of the application, never by a route. */
export const blockchainTransactionPolicy = createPolicy({
  modelName: 'BlockchainTransaction',
  checkAccess: () => false
});
