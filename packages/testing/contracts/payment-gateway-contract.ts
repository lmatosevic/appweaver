import type {
  GatewayPayment,
  PaymentCapability,
  PaymentGateway,
  WebhookHeaders
} from '@appweaver/payments';
import { ContractFactory, runner } from './contract-util';

/** The options of {@link testPaymentGatewayContract}. */
export type PaymentGatewayContractOptions<
  T extends PaymentGateway = PaymentGateway
> = {
  /** The currency of the payments, an ISO 4217 code in upper case. Default: `USD` */
  currency?: string;
  /**
   * Saves a payment method to a customer the way the client library of the provider does, returning its ID. The
   * payments charged at once, the captures, the refunds, the saved methods and the subscriptions are tested with it.
   */
  savedMethod?: (gateway: T, customerId: string) => string | Promise<string>;
  /** Returns the ID of a recurring price of the account, the subscriptions and the prices tested with it. */
  priceId?: (gateway: T) => string | Promise<string>;
  /** Returns a webhook request the provider signed with the secret of the gateway, its event then verified. */
  signedWebhook?: (
    gateway: T
  ) =>
    | { body: Buffer; headers: WebhookHeaders }
    | Promise<{ body: Buffer; headers: WebhookHeaders }>;
};

const CAPABILITIES: PaymentCapability[] = [
  'checkout',
  'manualCapture',
  'savedMethods',
  'subscriptions',
  'portal',
  'prices'
];

const UNSUPPORTED = { code: 'PAYMENT_CAPABILITY_UNSUPPORTED' };

/**
 * Tests a `PaymentGateway` driver against the behavior every driver shares, with the `describe` and `test` globals of
 * Jest, Vitest or Bun. The driver must call a mocked API or a test account, since the test creates real payments. A
 * capability the driver does not declare is tested to throw `PAYMENT_CAPABILITY_UNSUPPORTED`; what needs a customer
 * paying (a charge, a capture, a refund, a subscription) is tested only with the hooks of the options.
 *
 * @param {string} name - The name of the driver, i.e. `StripeGateway`.
 * @param {ContractFactory<PaymentGateway>} create - Creates the driver.
 * @param {PaymentGatewayContractOptions} [options] - The currency and the hooks standing for the customer.
 */
export function testPaymentGatewayContract<T extends PaymentGateway>(
  name: string,
  create: ContractFactory<T>,
  options: PaymentGatewayContractOptions<T> = {}
): void {
  const { describe, test, expect, beforeEach } = runner();
  const currency = options.currency ?? 'USD';
  const { savedMethod, priceId, signedWebhook } = options;
  let sequence = 0;

  describe(`${name} implements the PaymentGateway contract`, () => {
    let gateway: T;

    /** A key no other test of the run has used. */
    const key = (prefix: string) =>
      `contract-${prefix}-${Date.now()}-${++sequence}`;

    const createCustomer = () =>
      gateway.createCustomer({
        email: 'contract@example.com',
        name: 'Contract Test',
        locale: 'en',
        metadata: { contract: 'true' }
      });

    /** A payment of a new customer, charged to a saved payment method. */
    const charge = async (
      amount: number,
      captureMethod: 'automatic' | 'manual' = 'automatic'
    ): Promise<GatewayPayment> => {
      const customer = await createCustomer();
      const paymentMethodId = await savedMethod!(gateway, customer.id);
      return gateway.createPayment({
        amount,
        currency,
        captureMethod,
        idempotencyKey: key('charge'),
        customerId: customer.id,
        paymentMethodId,
        offSession: true
      });
    };

    beforeEach(async () => {
      gateway = await create();
    });

    test('declares the capabilities it supports', () => {
      for (const capability of gateway.capabilities) {
        expect(CAPABILITIES.includes(capability)).toBe(true);
        expect(gateway.supports(capability)).toBe(true);
      }
      for (const capability of CAPABILITIES) {
        expect(gateway.supports(capability)).toBe(
          gateway.capabilities.includes(capability)
        );
      }
      expect(typeof gateway.config.name).toBe('string');
    });

    test('creates, updates and deletes a customer', async () => {
      const customer = await createCustomer();
      expect(typeof customer.id).toBe('string');
      expect(customer.email).toBe('contract@example.com');

      const updated = await gateway.updateCustomer(customer.id, {
        email: 'changed@example.com',
        name: 'Changed'
      });
      expect(updated).toMatchObject({
        id: customer.id,
        email: 'changed@example.com',
        name: 'Changed'
      });

      await expect(
        gateway.deleteCustomer(customer.id)
      ).resolves.toBeUndefined();
    });

    test('creates a payment the client confirms', async () => {
      const customer = await createCustomer();
      const payment = await gateway.createPayment({
        amount: 1250,
        currency,
        captureMethod: 'automatic',
        idempotencyKey: key('payment'),
        customerId: customer.id,
        description: 'Contract payment',
        metadata: { order: '42' }
      });

      expect(typeof payment.id).toBe('string');
      expect(payment).toMatchObject({
        status: 'pending',
        amount: 1250,
        currency,
        amountCaptured: 0,
        amountRefunded: 0,
        customerId: customer.id
      });
      expect(typeof payment.livemode).toBe('boolean');
      expect(payment.nextAction.type === 'none').toBe(false);
      expect(payment.metadata.order).toBe('42');

      const read = await gateway.getPayment(payment.id);
      expect(read).toMatchObject({
        id: payment.id,
        status: 'pending',
        amount: 1250,
        currency
      });
      expect(read.metadata.order).toBe('42');
    });

    test('creates the payment of an idempotency key once', async () => {
      const input = {
        amount: 300,
        currency,
        captureMethod: 'automatic' as const,
        idempotencyKey: key('once')
      };

      const first = await gateway.createPayment(input);
      const second = await gateway.createPayment(input);

      expect(second.id).toBe(first.id);
    });

    test('cancels a payment that is not paid', async () => {
      const payment = await gateway.createPayment({
        amount: 500,
        currency,
        captureMethod: 'automatic',
        idempotencyKey: key('cancel')
      });

      const canceled = await gateway.cancelPayment(payment.id);

      expect(canceled).toMatchObject({ id: payment.id, status: 'canceled' });
      expect(canceled.nextAction).toEqual({ type: 'none' });
      await expect(gateway.getPayment(payment.id)).resolves.toMatchObject({
        status: 'canceled'
      });
    });

    test('rejects a payment it does not know', async () => {
      await expect(
        gateway.getPayment('contract_missing_payment')
      ).rejects.toMatchObject({ code: 'PAYMENT_REQUEST_INVALID' });
    });

    if (savedMethod) {
      test('charges a saved payment method at once', async () => {
        const payment = await charge(1000);

        expect(payment).toMatchObject({
          status: 'succeeded',
          amount: 1000,
          amountCaptured: 1000,
          amountRefunded: 0
        });
        expect(typeof payment.paymentMethodId).toBe('string');
        expect(payment.nextAction).toEqual({ type: 'none' });
      });

      test('refunds a part of a payment', async () => {
        const payment = await charge(1000);

        const refund = await gateway.refundPayment({
          paymentId: payment.id,
          amount: 400,
          idempotencyKey: key('refund'),
          reason: 'Contract refund'
        });

        expect(typeof refund.id).toBe('string');
        expect(refund).toMatchObject({
          paymentId: payment.id,
          amount: 400,
          currency
        });
        expect(['pending', 'succeeded'].includes(refund.status)).toBe(true);
        await expect(gateway.getPayment(payment.id)).resolves.toMatchObject({
          status: 'succeeded',
          amountRefunded: 400
        });
      });

      test('authorizes a payment, then captures a part of it', async () => {
        if (!gateway.supports('manualCapture')) {
          await expect(gateway.capturePayment('any')).rejects.toMatchObject(
            UNSUPPORTED
          );
          return;
        }
        const payment = await charge(1000, 'manual');
        expect(payment).toMatchObject({
          status: 'authorized',
          amountCaptured: 0
        });

        const captured = await gateway.capturePayment(
          payment.id,
          600,
          key('capture')
        );

        expect(captured).toMatchObject({
          id: payment.id,
          status: 'succeeded',
          amountCaptured: 600
        });
      });

      test('lists, selects and detaches the saved payment methods', async () => {
        if (!gateway.supports('savedMethods')) {
          await expect(gateway.listPaymentMethods('any')).rejects.toMatchObject(
            UNSUPPORTED
          );
          return;
        }
        const customer = await createCustomer();
        const methodId = await savedMethod(gateway, customer.id);

        const methods = await gateway.listPaymentMethods(customer.id);
        const method = methods.find((entry) => entry.id === methodId);
        expect(method).toBeDefined();
        expect(typeof method!.type).toBe('string');
        expect(method!.customerId).toBe(customer.id);

        await expect(
          gateway.setDefaultPaymentMethod(customer.id, methodId)
        ).resolves.toBeUndefined();
        await expect(
          gateway.detachPaymentMethod(methodId)
        ).resolves.toBeUndefined();
        const left = await gateway.listPaymentMethods(customer.id);
        expect(left.some((entry) => entry.id === methodId)).toBe(false);
      });
    }

    test('creates a hosted checkout page', async () => {
      const input = {
        mode: 'payment' as const,
        successUrl: 'https://example.com/success',
        cancelUrl: 'https://example.com/cancel',
        idempotencyKey: key('checkout'),
        amount: 2500,
        currency,
        description: 'Contract checkout',
        metadata: { order: '43' }
      };
      if (!gateway.supports('checkout')) {
        await expect(gateway.createCheckout(input)).rejects.toMatchObject(
          UNSUPPORTED
        );
        await expect(gateway.getCheckout('any')).rejects.toMatchObject(
          UNSUPPORTED
        );
        await expect(gateway.expireCheckout('any')).rejects.toMatchObject(
          UNSUPPORTED
        );
        return;
      }

      const checkout = await gateway.createCheckout(input);

      expect(typeof checkout.id).toBe('string');
      expect(checkout.status).toBe('open');
      expect(typeof checkout.url).toBe('string');
      expect(checkout.metadata).toMatchObject({ order: '43' });
      await expect(gateway.getCheckout(checkout.id)).resolves.toMatchObject({
        id: checkout.id,
        status: 'open'
      });
    });

    test('closes an open checkout page, once', async () => {
      if (!gateway.supports('checkout')) {
        return;
      }
      const checkout = await gateway.createCheckout({
        mode: 'payment',
        successUrl: 'https://example.com/success',
        cancelUrl: 'https://example.com/cancel',
        idempotencyKey: key('expired-checkout'),
        amount: 2500,
        currency,
        description: 'Contract checkout'
      });

      const expired = await gateway.expireCheckout(checkout.id);
      const again = await gateway.expireCheckout(checkout.id);

      expect(expired).toMatchObject({ id: checkout.id, status: 'expired' });
      expect(again).toMatchObject({ id: checkout.id, status: 'expired' });
      await expect(gateway.getCheckout(checkout.id)).resolves.toMatchObject({
        status: 'expired'
      });
    });

    test('starts saving a payment method', async () => {
      if (!gateway.supports('savedMethods')) {
        await expect(gateway.createSetup('any')).rejects.toMatchObject(
          UNSUPPORTED
        );
        await expect(
          gateway.setDefaultPaymentMethod('any', 'any')
        ).rejects.toMatchObject(UNSUPPORTED);
        await expect(gateway.detachPaymentMethod('any')).rejects.toMatchObject(
          UNSUPPORTED
        );
        return;
      }
      const customer = await createCustomer();

      const setup = await gateway.createSetup(customer.id, key('setup'));

      expect(typeof setup.id).toBe('string');
      expect(setup.status).toBe('pending');
      expect(setup.nextAction.type).toBe('confirm');
      await expect(gateway.listPaymentMethods(customer.id)).resolves.toEqual(
        []
      );
    });

    test('lists the recurring prices', async () => {
      if (!gateway.supports('prices')) {
        await expect(gateway.listPrices()).rejects.toMatchObject(UNSUPPORTED);
        return;
      }
      const expected = await priceId?.(gateway);

      const prices = await gateway.listPrices();

      for (const price of prices) {
        expect(typeof price.id).toBe('string');
        expect(Number.isInteger(price.amount)).toBe(true);
        expect(price.currency).toBe(price.currency.toUpperCase());
        expect(['day', 'week', 'month', 'year'].includes(price.interval)).toBe(
          true
        );
        expect(price.intervalCount > 0).toBe(true);
        expect(typeof price.active).toBe('boolean');
      }
      if (expected) {
        expect(prices.some((price) => price.id === expected)).toBe(true);
      }
    });

    test('creates a session of the customer portal', async () => {
      if (!gateway.supports('portal')) {
        await expect(
          gateway.createPortalSession('any', 'https://example.com')
        ).rejects.toMatchObject(UNSUPPORTED);
        return;
      }
      const customer = await createCustomer();

      const session = await gateway.createPortalSession(
        customer.id,
        'https://example.com/account'
      );

      expect(typeof session.url).toBe('string');
    });

    test('refuses the subscriptions it does not support', async () => {
      if (gateway.supports('subscriptions')) {
        return;
      }
      await expect(
        gateway.createSubscription({
          customerId: 'any',
          priceId: 'any',
          idempotencyKey: key('subscription')
        })
      ).rejects.toMatchObject(UNSUPPORTED);
      await expect(gateway.getSubscription('any')).rejects.toMatchObject(
        UNSUPPORTED
      );
      await expect(gateway.updateSubscription('any', {})).rejects.toMatchObject(
        UNSUPPORTED
      );
      await expect(gateway.cancelSubscription('any')).rejects.toMatchObject(
        UNSUPPORTED
      );
      await expect(gateway.getInvoice('any')).rejects.toMatchObject(
        UNSUPPORTED
      );
    });

    if (savedMethod && priceId) {
      test('creates, changes and cancels a subscription', async () => {
        if (!gateway.supports('subscriptions')) {
          return;
        }
        const customer = await createCustomer();
        const paymentMethodId = await savedMethod(gateway, customer.id);
        const price = await priceId(gateway);

        const subscription = await gateway.createSubscription({
          customerId: customer.id,
          priceId: price,
          idempotencyKey: key('subscription'),
          paymentMethodId,
          metadata: { plan: 'contract' }
        });

        expect(typeof subscription.id).toBe('string');
        expect(subscription).toMatchObject({
          status: 'active',
          customerId: customer.id,
          priceId: price,
          quantity: 1,
          cancelAtPeriodEnd: false
        });
        expect(subscription.nextAction).toEqual({ type: 'none' });
        expect(subscription.metadata.plan).toBe('contract');
        expect(subscription.currentPeriodEnd instanceof Date).toBe(true);
        await expect(
          gateway.getSubscription(subscription.id)
        ).resolves.toMatchObject({ id: subscription.id, status: 'active' });

        const invoice = await gateway.getInvoice(subscription.latestInvoiceId!);
        expect(invoice).toMatchObject({
          id: subscription.latestInvoiceId,
          status: 'paid',
          customerId: customer.id,
          subscriptionId: subscription.id
        });
        expect(Number.isInteger(invoice.amountDue)).toBe(true);
        expect(invoice.amountPaid).toBe(invoice.amountDue);
        expect(invoice.currency).toBe(invoice.currency.toUpperCase());

        const changed = await gateway.updateSubscription(subscription.id, {
          quantity: 2,
          cancelAtPeriodEnd: true
        });
        expect(changed).toMatchObject({
          id: subscription.id,
          quantity: 2,
          cancelAtPeriodEnd: true
        });

        const canceled = await gateway.cancelSubscription(subscription.id);
        expect(canceled).toMatchObject({
          id: subscription.id,
          status: 'canceled'
        });
        expect(canceled.canceledAt instanceof Date).toBe(true);
      });
    }

    test('refuses a webhook without a valid signature', async () => {
      await expect(
        gateway.verifyWebhook(Buffer.from('{}'), {}, 300_000)
      ).rejects.toMatchObject({ code: 'PAYMENT_WEBHOOK_INVALID' });
    });

    if (signedWebhook) {
      test('verifies and normalizes a signed webhook', async () => {
        const { body, headers } = await signedWebhook(gateway);

        const event = await gateway.verifyWebhook(body, headers, 300_000);

        expect(typeof event.id).toBe('string');
        expect(typeof event.type).toBe('string');
        expect(event.occurredAt instanceof Date).toBe(true);
        expect(typeof event.livemode).toBe('boolean');
        expect(typeof event.data.kind).toBe('string');
      });

      test('refuses a signed webhook whose body was changed', async () => {
        const { body, headers } = await signedWebhook(gateway);

        await expect(
          gateway.verifyWebhook(
            Buffer.concat([body, Buffer.from(' ')]),
            headers,
            300_000
          )
        ).rejects.toMatchObject({ code: 'PAYMENT_WEBHOOK_INVALID' });
      });
    }

    test('reports its health', async () => {
      const result = await gateway.checkHealth();

      expect(typeof result.success).toBe('boolean');
    });
  });
}
