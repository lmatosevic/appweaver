import { createModel } from '@appweaver/data';
import {
  amount,
  audit,
  currency,
  internal,
  provider,
  subscriptionRelations,
  text
} from '../model-util';

// A payment of a gateway and its state, moved by the webhooks of the gateway
export default createModel({
  name: 'Payment',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    provider,
    // Set once the gateway created the payment
    providerPaymentId: text(255),
    // The hosted checkout the payment is paid on
    providerCheckoutId: text(255),
    status: {
      type: 'enum',
      values: [
        'pending',
        'requiresAction',
        'processing',
        'authorized',
        'succeeded',
        'failed',
        'canceled'
      ],
      default: 'pending'
    },
    amount: { ...amount, default: undefined, example: 1999 },
    currency,
    amountCaptured: amount,
    amountRefunded: amount,
    captureMethod: {
      type: 'enum',
      values: ['automatic', 'manual'],
      default: 'automatic'
    },
    disputed: { type: 'boolean', default: false },
    livemode: { type: 'boolean', default: false },
    userId: text(255),
    // Receives the emails of a payment without a customer, i.e. of a guest
    email: text(320),
    // The ID of the PaymentMethod paying, which may be detached later
    paymentMethodId: text(255),
    description: text(1000),
    // What the payment is for in the application, i.e. `Order` and the ID of an order
    reference: text(255),
    referenceType: text(255),
    // The same key returns the same payment, so a repeated request never charges twice
    idempotencyKey: { ...text(255), unique: true, hidden: true },
    failureCode: text(255),
    failureMessage: text(1000),
    receiptUrl: text(2048),
    metadata: { type: 'json', required: false },
    paidAt: { type: 'dateTime', required: false },
    canceledAt: { type: 'dateTime', required: false }
  },
  relations: {
    customer: {
      model: 'PaymentCustomer',
      type: 'manyToOne',
      mappedBy: 'payments',
      required: false,
      onDelete: 'setNull',
      ...internal,
      output: { type: 'none' }
    },
    ...subscriptionRelations({
      subscription: {
        model: 'PaymentSubscription',
        type: 'manyToOne',
        mappedBy: 'payments',
        required: false,
        onDelete: 'setNull',
        ...internal,
        output: { type: 'none' }
      }
    }),
    // The ledger of the payment: its charge, refunds and disputes
    transactions: {
      model: 'PaymentTransaction',
      type: 'oneToMany',
      mappedBy: 'payment',
      required: false,
      ...internal,
      output: { type: 'single' }
    },
    ...subscriptionRelations({
      invoices: {
        model: 'PaymentInvoice',
        type: 'oneToMany',
        mappedBy: 'payment',
        required: false,
        ...internal,
        output: { type: 'none' }
      }
    })
  },
  unique: [['provider', 'providerPaymentId']],
  index: [
    ['userId', '-createdAt'],
    ['status', 'createdAt'],
    ['referenceType', 'reference'],
    ['provider', 'providerCheckoutId']
  ]
});
