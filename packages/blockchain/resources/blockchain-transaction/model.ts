import { createModel } from '@appweaver/data';
import { amount, audit, chainId, network, text } from '../model-util';

// A transaction the application sent, stored once signed, before it is broadcast, and followed until it is final
export default createModel({
  name: 'BlockchainTransaction',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    network,
    // The name of the wallet that signed it, a key of `blockchain.wallets`
    wallet: { type: 'string', maxLength: 64 },
    fromAddress: chainId,
    toAddress: chainId,
    value: amount,
    nonce: { type: 'int', minimum: 0 },
    status: {
      type: 'enum',
      values: ['pending', 'submitted', 'confirmed', 'failed', 'dropped'],
      default: 'pending'
    },
    // The status the handlers of the events were told of, behind `status` until they are
    notifiedStatus: text(16),
    notifyAttempts: { type: 'int', default: 0, minimum: 0 },
    // Until when the worker running the handlers of its event holds the record, renewed while they run
    leasedUntil: { type: 'dateTime', required: false },
    // Known since the transaction was signed
    hash: { type: 'string', maxLength: 128 },
    // The address of the token contract of a token transfer
    token: text(128),
    // The address and the function of a contract call
    contract: text(128),
    functionName: text(255),
    // A name telling the transactions of a feature apart, i.e. `payout`
    reference: text(255),
    metadata: { type: 'json', required: false },
    blockNumber: { type: 'bigInt', required: false },
    fee: text(80),
    lastError: text(2000),
    submittedAt: { type: 'dateTime', required: false },
    finalizedAt: { type: 'dateTime', required: false }
  },
  index: [['network', 'hash'], ['status', 'updatedAt'], ['reference']]
});
