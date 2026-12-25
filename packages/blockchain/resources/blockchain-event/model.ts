import { createModel } from '@appweaver/data';
import { audit, chainId, network, text } from '../model-util';

// An event of a contract read for a listener, stored once and handed to its handler by a worker
export default createModel({
  name: 'BlockchainEvent',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    network,
    // The name of the listener the event was read for
    listener: { type: 'string', maxLength: 255 },
    address: chainId,
    // The name of the event, i.e. `Transfer`
    event: { type: 'string', maxLength: 255 },
    // The arguments by name, the integers as decimal strings
    args: { type: 'json', required: false },
    blockNumber: { type: 'bigInt' },
    blockHash: chainId,
    transactionHash: chainId,
    logIndex: { type: 'int', minimum: 0 },
    status: {
      type: 'enum',
      values: ['received', 'processed', 'failed'],
      default: 'received'
    },
    attempts: { type: 'int', default: 0, minimum: 0 },
    lastError: text(2000),
    // Until when the worker running its handler holds the record, renewed while the handler runs
    leasedUntil: { type: 'dateTime', required: false },
    processedAt: { type: 'dateTime', required: false }
  },
  unique: [['network', 'listener', 'transactionHash', 'logIndex']],
  index: [['status', 'createdAt']]
});
