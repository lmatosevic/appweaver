import { createModel } from '@appweaver/data';
import { provider, text } from '../model-util';

// A webhook event received from a gateway, stored once by its ID and processed by a worker
export default createModel({
  name: 'PaymentWebhookEvent',
  id: { type: 'string', generator: 'uuid(7)' },
  audit: { createdById: false },
  scalars: {
    provider,
    providerEventId: { type: 'string', maxLength: 255 },
    // The type of the event as the gateway names it, i.e. `payment_intent.succeeded`
    type: { type: 'string', maxLength: 255 },
    // What the event is about, i.e. `payment`
    kind: { type: 'string', maxLength: 32 },
    status: {
      type: 'enum',
      values: ['received', 'processed', 'failed', 'ignored'],
      default: 'received'
    },
    attempts: { type: 'int', default: 0, minimum: 0 },
    livemode: { type: 'boolean', default: false },
    lastError: text(2000),
    // Until when the worker processing the event holds the record, renewed while it is processed
    leasedUntil: { type: 'dateTime', required: false },
    // The normalized object of the event, without the secrets the client confirms a payment with
    payload: { type: 'json', required: false },
    occurredAt: { type: 'dateTime' },
    processedAt: { type: 'dateTime', required: false }
  },
  unique: [['provider', 'providerEventId']],
  index: [['status', 'createdAt']]
});
