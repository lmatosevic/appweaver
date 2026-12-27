import { createModel } from '@appweaver/data';
import { audit, internal, provider, text } from '../model-util';

// A subscription of a gateway, renewed by it and moved by its webhooks
export default createModel({
  name: 'PaymentSubscription',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    provider,
    providerSubscriptionId: text(255),
    status: {
      type: 'enum',
      values: [
        'incomplete',
        'trialing',
        'active',
        'pastDue',
        'unpaid',
        'paused',
        'canceled'
      ],
      default: 'incomplete'
    },
    userId: text(255),
    // The key of its plan, kept when the plan is removed
    planKey: text(255),
    providerPriceId: { type: 'string', maxLength: 255 },
    quantity: { type: 'int', default: 1, minimum: 1 },
    cancelAtPeriodEnd: { type: 'boolean', default: false },
    livemode: { type: 'boolean', default: false },
    currentPeriodStart: { type: 'dateTime', required: false },
    currentPeriodEnd: { type: 'dateTime', required: false },
    trialEnd: { type: 'dateTime', required: false },
    canceledAt: { type: 'dateTime', required: false },
    endedAt: { type: 'dateTime', required: false },
    // Since when a renewal is unpaid, the start of the grace period
    pastDueAt: { type: 'dateTime', required: false },
    // The same key returns the same subscription, so a repeated request never subscribes twice
    idempotencyKey: { ...text(255), unique: true, hidden: true },
    // Started on a hosted page of the gateway
    checkout: { type: 'boolean', default: false, hidden: true },
    metadata: { type: 'json', required: false }
  },
  relations: {
    customer: {
      model: 'PaymentCustomer',
      type: 'manyToOne',
      mappedBy: 'subscriptions',
      onDelete: 'restrict',
      ...internal,
      output: { type: 'none' }
    },
    plan: {
      model: 'PaymentPlan',
      type: 'manyToOne',
      mappedBy: 'subscriptions',
      required: false,
      onDelete: 'setNull',
      ...internal,
      output: { type: 'always' }
    },
    payments: {
      model: 'Payment',
      type: 'oneToMany',
      mappedBy: 'subscription',
      required: false,
      ...internal,
      output: { type: 'none' }
    },
    invoices: {
      model: 'PaymentInvoice',
      type: 'oneToMany',
      mappedBy: 'subscription',
      required: false,
      ...internal,
      output: { type: 'none' }
    }
  },
  unique: [['provider', 'providerSubscriptionId']],
  index: [
    ['userId', 'status'],
    ['status', 'updatedAt']
  ]
});
