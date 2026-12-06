import { createModel } from '@appweaver/data';
import { amount, currency, internal, provider, text } from '../model-util';

// An entry of the ledger of a payment, appended by the module and never changed by a user
export default createModel({
  name: 'PaymentTransaction',
  id: { type: 'string', generator: 'uuid(7)' },
  audit: { updatedAt: false, createdById: false },
  scalars: {
    provider,
    // The ID of the charge, the refund or the dispute at the gateway
    providerTransactionId: { type: 'string', maxLength: 255 },
    userId: text(255),
    type: {
      type: 'enum',
      values: ['authorization', 'capture', 'charge', 'refund', 'dispute']
    },
    status: {
      type: 'enum',
      values: ['pending', 'succeeded', 'failed', 'canceled', 'won', 'lost']
    },
    amount: { ...amount, default: undefined },
    currency,
    // What the gateway keeps of the amount, once it is known
    fee: { type: 'bigInt', required: false, minimum: 0 },
    reason: text(255),
    failureReason: text(1000),
    occurredAt: { type: 'dateTime' }
  },
  relations: {
    payment: {
      model: 'Payment',
      type: 'manyToOne',
      mappedBy: 'transactions',
      onDelete: 'restrict',
      ...internal,
      output: { type: 'none' }
    }
  },
  unique: [['provider', 'type', 'providerTransactionId']],
  index: [['userId', '-occurredAt']]
});
