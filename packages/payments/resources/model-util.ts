import { RelationField } from '@appweaver/common';
import { paymentsSubscriptionsConfig } from '../config';

/** An optional string column of a payment model. */
export const text = (maxLength: number) =>
  ({ type: 'string', required: false, maxLength }) as const;

/** The name of the gateway of a record, a key of `payments.gateways`. */
export const provider = { type: 'string', maxLength: 64 } as const;

/** An amount in the minor units of its currency. */
export const amount = { type: 'bigInt', minimum: 0, default: 0 } as const;

/** An ISO 4217 currency code. */
export const currency = {
  type: 'string',
  minLength: 3,
  maxLength: 3,
  example: 'USD'
} as const;

/** The audit fields of the payment records, written by the module and never by a user. */
export const audit = { createdById: false } as const;

/** A relation the module writes itself, so the routes never take it as input. */
export const internal = { input: { type: 'none' } } as const;

/**
 * The relations of a payment model to the models of the subscriptions, left out with `payments.subscriptions.enabled`
 * off, when those models get no tables. Typed as present, since a model declares the names of its relations.
 */
export function subscriptionRelations<T extends Record<string, RelationField>>(
  relations: T
): T {
  return paymentsSubscriptionsConfig.ENABLED ? relations : ({} as T);
}
