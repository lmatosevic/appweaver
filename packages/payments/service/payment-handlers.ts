import { PaymentEvent, PaymentEventType } from '../types';

/** A handler of the events of the payments. A thrown error has the event delivered again. */
export type PaymentEventHandler = (event: PaymentEvent) => unknown;

const PAYMENT_HANDLERS = Symbol.for('appweaver.PaymentEventHandlers');
const globals = globalThis as {
  [PAYMENT_HANDLERS]?: Map<string, Set<PaymentEventHandler>>;
};
const handlers = (globals[PAYMENT_HANDLERS] ??= new Map<
  string,
  Set<PaymentEventHandler>
>());

/**
 * Listens to the events of the payments: a paid, failed or refunded payment, a started, changed or canceled
 * subscription, a paid invoice. An event is stored with the change it tells of and delivered at least once, with the
 * same `id` on every delivery, so a handler doing something once checks it. A handler that throws has the event
 * delivered again, to every handler, up to `payments.eventMaxAttempts` times.
 *
 * @example
 * onPaymentEvent('payment.succeeded', async ({ payment }) => {
 *   await orders.markPaid(payment!.reference!);
 * });
 *
 * @param {PaymentEventType | PaymentEventType[] | '*'} type - The types of the events, `'*'` for all of them.
 * @param {PaymentEventHandler} handler - The handler.
 * @return {Function} Removes the handler.
 */
export function onPaymentEvent(
  type: PaymentEventType | PaymentEventType[] | '*',
  handler: PaymentEventHandler
): () => void {
  const types = [type].flat();
  for (const name of types) {
    let set = handlers.get(name);
    if (!set) {
      handlers.set(name, (set = new Set()));
    }
    set.add(handler);
  }
  return () => types.forEach((name) => handlers.get(name)?.delete(handler));
}

/**
 * Returns the handlers of a type of event, the ones of every type last.
 *
 * @param {PaymentEventType} type - The type of the event.
 * @return {PaymentEventHandler[]} The handlers.
 */
export function paymentEventHandlers(
  type: PaymentEventType
): PaymentEventHandler[] {
  return [...(handlers.get(type) ?? []), ...(handlers.get('*') ?? [])];
}
