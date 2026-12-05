import {
  onPaymentEvent,
  paymentEventHandlers
} from '../../service/payment-handlers';

describe('onPaymentEvent', () => {
  test('registers a handler of one type, several types or every type', () => {
    const one = jest.fn();
    const several = jest.fn();
    const all = jest.fn();
    const stops = [
      onPaymentEvent('payment.succeeded', one),
      onPaymentEvent(['payment.succeeded', 'payment.failed'], several),
      onPaymentEvent('*', all)
    ];

    expect(paymentEventHandlers('payment.succeeded')).toEqual([
      one,
      several,
      all
    ]);
    expect(paymentEventHandlers('payment.failed')).toEqual([several, all]);
    expect(paymentEventHandlers('refund.succeeded')).toEqual([all]);

    stops.forEach((stop) => stop());
  });

  test('removes the handler with the returned function', () => {
    const handler = jest.fn();
    const stop = onPaymentEvent(['invoice.paid', 'refund.failed'], handler);

    stop();
    stop();

    expect(paymentEventHandlers('invoice.paid')).toEqual([]);
    expect(paymentEventHandlers('refund.failed')).toEqual([]);
  });
});

describe('paymentEventHandlers', () => {
  test('returns no handler for a type nothing listens to', () => {
    expect(paymentEventHandlers('dispute.opened')).toEqual([]);
  });
});
