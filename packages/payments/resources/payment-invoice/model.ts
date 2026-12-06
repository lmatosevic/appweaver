import { createModel } from '@appweaver/data';
import {
  amount,
  audit,
  currency,
  internal,
  provider,
  text
} from '../model-util';

// An invoice of a subscription: one per period, collected by a payment
export default createModel({
  name: 'PaymentInvoice',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    provider,
    providerInvoiceId: { type: 'string', maxLength: 255 },
    status: {
      type: 'enum',
      values: ['draft', 'open', 'paid', 'uncollectible', 'void'],
      default: 'open'
    },
    userId: text(255),
    // The ID of the PaymentCustomer invoiced
    customerId: text(255),
    number: text(255),
    amountDue: amount,
    amountPaid: amount,
    currency,
    attemptCount: { type: 'int', default: 0, minimum: 0 },
    periodStart: { type: 'dateTime', required: false },
    periodEnd: { type: 'dateTime', required: false },
    nextAttemptAt: { type: 'dateTime', required: false },
    hostedUrl: text(2048),
    pdfUrl: text(2048),
    paidAt: { type: 'dateTime', required: false }
  },
  relations: {
    subscription: {
      model: 'PaymentSubscription',
      type: 'manyToOne',
      mappedBy: 'invoices',
      required: false,
      onDelete: 'setNull',
      ...internal,
      output: { type: 'none' }
    },
    payment: {
      model: 'Payment',
      type: 'manyToOne',
      mappedBy: 'invoices',
      required: false,
      onDelete: 'setNull',
      ...internal,
      output: { type: 'none' }
    }
  },
  unique: [['provider', 'providerInvoiceId']],
  index: [['userId', '-createdAt']]
});
