import { createModel } from '@appweaver/data';
import {
  audit,
  internal,
  provider,
  subscriptionRelations,
  text
} from '../model-util';

// The customer of a gateway, kept once its user is deleted, since the payments outlive them
export default createModel({
  name: 'PaymentCustomer',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    provider,
    providerCustomerId: { type: 'string', maxLength: 255 },
    // No relation to the auth model, so deleting a user never deletes or blocks the financial records
    userId: text(255),
    email: text(320),
    name: text(255),
    locale: text(16),
    // The ID of the PaymentMethod charged by default
    defaultPaymentMethodId: text(255),
    // Set once the customer is deleted at the gateway, its personal data cleared
    deletedAtProvider: { type: 'dateTime', required: false }
  },
  relations: {
    paymentMethods: {
      model: 'PaymentMethod',
      type: 'oneToMany',
      mappedBy: 'customer',
      required: false,
      ...internal,
      output: { type: 'none' }
    },
    payments: {
      model: 'Payment',
      type: 'oneToMany',
      mappedBy: 'customer',
      required: false,
      ...internal,
      output: { type: 'none' }
    },
    ...subscriptionRelations({
      subscriptions: {
        model: 'PaymentSubscription',
        type: 'oneToMany',
        mappedBy: 'customer',
        required: false,
        ...internal,
        output: { type: 'none' }
      }
    })
  },
  unique: [['provider', 'providerCustomerId']],
  index: [['userId', 'provider']]
});
