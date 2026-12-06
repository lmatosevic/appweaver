import { PaymentGateway } from '../../gateway/payment-gateway';
import { GatewayConfig, PaymentCapability } from '../../types';

/** A gateway taking payments only, every optional capability left to the base class. */
class MinimalGateway extends PaymentGateway {
  public readonly capabilities: readonly PaymentCapability[] = [];
  createCustomer = jest.fn();
  updateCustomer = jest.fn();
  deleteCustomer = jest.fn();
  createPayment = jest.fn();
  getPayment = jest.fn();
  cancelPayment = jest.fn();
  refundPayment = jest.fn();
  verifyWebhook = jest.fn();
  checkHealth = jest.fn();
}

const config: GatewayConfig = {
  name: 'bank-eu',
  driver: 'bank',
  timeout: 1000,
  maxRetries: 0,
  countries: [],
  currencies: []
};

describe('PaymentGateway', () => {
  const gateway = new MinimalGateway(config);

  test('keeps its config', () => {
    expect(gateway.config).toBe(config);
  });

  describe('supports', () => {
    test('tells the capabilities of the driver', () => {
      class CheckoutGateway extends MinimalGateway {
        public readonly capabilities: readonly PaymentCapability[] = [
          'checkout'
        ];
      }

      expect(gateway.supports('checkout')).toBe(false);
      expect(new CheckoutGateway(config).supports('checkout')).toBe(true);
      expect(new CheckoutGateway(config).supports('portal')).toBe(false);
    });
  });

  test.each<[string, PaymentCapability, () => Promise<unknown>]>([
    ['capturePayment', 'manualCapture', () => gateway.capturePayment('pi_1')],
    [
      'createCheckout',
      'checkout',
      () =>
        gateway.createCheckout({
          mode: 'payment',
          successUrl: 'https://app.test',
          cancelUrl: 'https://app.test',
          idempotencyKey: 'k'
        })
    ],
    ['getCheckout', 'checkout', () => gateway.getCheckout('cs_1')],
    ['expireCheckout', 'checkout', () => gateway.expireCheckout('cs_1')],
    ['createSetup', 'savedMethods', () => gateway.createSetup('cus_1')],
    [
      'listPaymentMethods',
      'savedMethods',
      () => gateway.listPaymentMethods('cus_1')
    ],
    [
      'detachPaymentMethod',
      'savedMethods',
      () => gateway.detachPaymentMethod('pm_1')
    ],
    [
      'setDefaultPaymentMethod',
      'savedMethods',
      () => gateway.setDefaultPaymentMethod('cus_1', 'pm_1')
    ],
    [
      'createSubscription',
      'subscriptions',
      () =>
        gateway.createSubscription({
          customerId: 'cus_1',
          priceId: 'price_1',
          idempotencyKey: 'k'
        })
    ],
    [
      'getSubscription',
      'subscriptions',
      () => gateway.getSubscription('sub_1')
    ],
    [
      'updateSubscription',
      'subscriptions',
      () => gateway.updateSubscription('sub_1', {})
    ],
    [
      'cancelSubscription',
      'subscriptions',
      () => gateway.cancelSubscription('sub_1')
    ],
    ['getInvoice', 'subscriptions', () => gateway.getInvoice('in_1')],
    ['listPrices', 'prices', () => gateway.listPrices()],
    [
      'createPortalSession',
      'portal',
      () => gateway.createPortalSession('cus_1', 'https://app.test')
    ]
  ])(
    '%s throws without the %s capability',
    async (_method, capability, call) => {
      await expect(call()).rejects.toMatchObject({
        code: 'PAYMENT_CAPABILITY_UNSUPPORTED',
        message: `The 'bank' driver of the 'bank-eu' gateway has no ${capability}`,
        details: { gateway: 'bank-eu', capability }
      });
    }
  );
});
