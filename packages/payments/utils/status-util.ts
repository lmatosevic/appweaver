import { PaymentStatus, SubscriptionStatus, TransactionStatus } from '../types';

/** The states a payment may move to from each state. A paid or canceled payment never moves again. */
const TRANSITIONS: Record<PaymentStatus, PaymentStatus[]> = {
  pending: [
    'requiresAction',
    'processing',
    'authorized',
    'succeeded',
    'failed',
    'canceled'
  ],
  requiresAction: [
    'pending',
    'processing',
    'authorized',
    'succeeded',
    'failed',
    'canceled'
  ],
  processing: [
    'requiresAction',
    'authorized',
    'succeeded',
    'failed',
    'canceled'
  ],
  authorized: ['succeeded', 'canceled'],
  // A failed attempt may be tried again with another payment method
  failed: [
    'pending',
    'requiresAction',
    'processing',
    'authorized',
    'succeeded',
    'canceled'
  ],
  succeeded: [],
  canceled: []
};

/**
 * Tells whether a payment may move from a state to another one.
 *
 * @param {PaymentStatus} from - The current state.
 * @param {PaymentStatus} to - The next state.
 * @return {boolean} `true` when the transition is allowed.
 */
export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * Returns the states a payment may come from to reach a state, the condition of the update moving it there.
 *
 * @param {PaymentStatus} to - The next state.
 * @return {PaymentStatus[]} The states allowed before it.
 */
export function statusesBefore(to: PaymentStatus): PaymentStatus[] {
  return (Object.keys(TRANSITIONS) as PaymentStatus[]).filter((from) =>
    TRANSITIONS[from].includes(to)
  );
}

/**
 * Tells whether a payment is in a final state: paid or canceled.
 *
 * @param {PaymentStatus} status - The state.
 * @return {boolean} `true` for a final state.
 */
export function isFinalStatus(status: PaymentStatus): boolean {
  return TRANSITIONS[status].length === 0;
}

/** The states of a payment the reconciliation reads from the gateway again. */
export const OPEN_STATUSES: PaymentStatus[] = [
  'pending',
  'requiresAction',
  'processing',
  'authorized',
  'failed'
];

/** The states of a subscription giving access to what it pays for. */
export const ACTIVE_SUBSCRIPTION_STATUSES: SubscriptionStatus[] = [
  'trialing',
  'active'
];

/** The states of a ledger entry that never change again. */
export const FINAL_TRANSACTION_STATUSES: TransactionStatus[] = [
  'succeeded',
  'failed',
  'canceled',
  'won',
  'lost'
];

/** The time a call may be sent again in, below the day the gateways remember an idempotency key for. */
const RESEND_WINDOW = 23 * 3_600_000;

/**
 * Tells whether the gateway still remembers the first call of a record, so sending it again with its idempotency key
 * creates nothing twice.
 *
 * @param {Object} record - The payment or the subscription.
 * @return {boolean} Whether its call may be sent again.
 */
export function isResendable(record: { createdAt: Date }): boolean {
  return new Date(record.createdAt).valueOf() >= Date.now() - RESEND_WINDOW;
}
