import { createModel } from '@appweaver/data';
import { audit, internal, provider, text } from '../model-util';

// A payment method saved at a gateway: what the gateway tells of it, never the number of a card
export default createModel({
  name: 'PaymentMethod',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    provider,
    providerPaymentMethodId: { type: 'string', maxLength: 255 },
    userId: text(255),
    // The kind of the method, i.e. `card`
    type: { type: 'string', maxLength: 64 },
    brand: text(64),
    last4: text(4),
    expMonth: { type: 'int', required: false, minimum: 1, maximum: 12 },
    expYear: { type: 'int', required: false },
    // The same for the same card, telling a card saved twice
    fingerprint: text(255),
    country: text(2),
    isDefault: { type: 'boolean', default: false }
  },
  relations: {
    customer: {
      model: 'PaymentCustomer',
      type: 'manyToOne',
      mappedBy: 'paymentMethods',
      onDelete: 'cascade',
      ...internal,
      output: { type: 'none' }
    }
  },
  unique: [['provider', 'providerPaymentMethodId']],
  index: [['userId', 'provider']]
});
