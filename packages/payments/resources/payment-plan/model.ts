import { createModel } from '@appweaver/data';
import {
  amount,
  audit,
  currency,
  internal,
  provider,
  text
} from '../model-util';

// A recurring price of a gateway the users may subscribe to, named by a key of the application
export default createModel({
  name: 'PaymentPlan',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    // The name the application subscribes by, i.e. `pro-monthly`, the same on every gateway
    key: { type: 'string', maxLength: 255 },
    provider,
    providerPriceId: { type: 'string', maxLength: 255 },
    name: text(255),
    amount: { ...amount, default: undefined },
    currency,
    interval: { type: 'enum', values: ['day', 'week', 'month', 'year'] },
    intervalCount: { type: 'int', default: 1, minimum: 1 },
    trialDays: { type: 'int', required: false, minimum: 0 },
    active: { type: 'boolean', default: true }
  },
  relations: {
    subscriptions: {
      model: 'PaymentSubscription',
      type: 'oneToMany',
      mappedBy: 'plan',
      required: false,
      ...internal,
      output: { type: 'none' }
    }
  },
  unique: [
    ['provider', 'providerPriceId'],
    ['key', 'provider']
  ]
});
