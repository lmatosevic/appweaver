import { createModel } from '@appweaver/data';
import { provider, text } from '../model-util';

// An event of the payments, written with the change it tells of and delivered to the handlers afterwards
export default createModel({
  name: 'PaymentEvent',
  id: { type: 'string', generator: 'uuid(7)' },
  audit: { createdById: false },
  scalars: {
    // The type of the event, i.e. `payment.succeeded`
    type: { type: 'string', maxLength: 64 },
    provider,
    status: {
      type: 'enum',
      values: ['pending', 'delivered', 'failed'],
      default: 'pending'
    },
    attempts: { type: 'int', default: 0, minimum: 0 },
    userId: text(255),
    // The records the event is about, by their ID
    paymentId: text(255),
    transactionId: text(255),
    paymentMethodId: text(255),
    subscriptionId: text(255),
    invoiceId: text(255),
    lastError: text(2000),
    // Until when the worker running its handlers holds the record, renewed while they run
    leasedUntil: { type: 'dateTime', required: false },
    deliveredAt: { type: 'dateTime', required: false }
  },
  index: [['status', 'createdAt'], ['paymentId'], ['subscriptionId']]
});
