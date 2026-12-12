import { testPaymentGatewayContract } from '@appweaver/testing';
import {
  FAKE_ACTION_METHOD,
  FAKE_DECLINED_METHOD,
  FakePaymentGateway,
  onFakePaymentEvent,
  setFakeCheckoutUrl
} from '../../gateway/fake-gateway';
import { GatewayConfig, GatewayEvent } from '../../types';

const config: GatewayConfig = {
  name: 'fake',
  driver: 'fake',
  timeout: 1000,
  maxRetries: 0,
  countries: [],
  currencies: []
};

const event: GatewayEvent = {
  id: 'evt_1',
  type: 'payment.succeeded',
  occurredAt: new Date('2026-01-02T03:04:05.000Z'),
  livemode: false,
  data: { kind: 'ignored' }
};

testPaymentGatewayContract(
  'FakePaymentGateway',
  () => new FakePaymentGateway(config),
  {
    savedMethod: async (gateway, customerId) =>
      (await gateway.attachPaymentMethod(customerId)).id,
    priceId: (gateway) => gateway.addPrice().id,
    signedWebhook: (gateway) => gateway.signWebhook(event)
  }
);

describe('FakePaymentGateway', () => {
  let gateway: FakePaymentGateway;

  const types = () => gateway.events.map((entry) => entry.type);

  const pay = (input: Record<string, unknown> = {}) =>
    gateway.createPayment({
      amount: 1000,
      currency: 'USD',
      captureMethod: 'automatic',
      idempotencyKey: `key-${Math.random()}`,
      ...input
    });

  beforeEach(() => {
    gateway = new FakePaymentGateway(config);
  });

  afterEach(() => {
    onFakePaymentEvent(undefined);
    setFakeCheckoutUrl(undefined);
  });

  describe('onFakePaymentEvent', () => {
    test('delivers the events in their order, going on after a failed one', async () => {
      const received: string[] = [];
      onFakePaymentEvent(async (name, entry) => {
        received.push(`${name}:${entry.type}`);
        if (entry.type === 'payment_method.attached') {
          throw new Error('handler failed');
        }
      });
      const customer = await gateway.createCustomer({});

      const method = await gateway.attachPaymentMethod(customer.id);
      await pay({ customerId: customer.id, paymentMethodId: method.id });
      await gateway.flush();

      expect(received).toEqual([
        'fake:payment_method.attached',
        'fake:payment.succeeded'
      ]);
      expect(types()).toEqual(['payment_method.attached', 'payment.succeeded']);
    });
  });

  describe('createPayment', () => {
    test('declines the declined payment method', async () => {
      await expect(
        pay({ paymentMethodId: FAKE_DECLINED_METHOD })
      ).rejects.toMatchObject({
        code: 'PAYMENT_DECLINED',
        details: { gateway: 'fake', declineCode: 'generic_decline' }
      });
    });

    test('holds the payment of the action payment method', async () => {
      const payment = await pay({ paymentMethodId: FAKE_ACTION_METHOD });

      expect(payment).toMatchObject({
        status: 'requiresAction',
        nextAction: { type: 'confirm', clientSecret: `${payment.id}_secret` }
      });
    });

    test('pays a payment with a payment method it does not hold', async () => {
      const payment = await pay({ paymentMethodId: 'pm_other' });

      expect(payment).toMatchObject({
        status: 'succeeded',
        paymentMethodId: 'pm_other',
        chargeId: `ch_${payment.id}`
      });
      expect(payment.paymentMethod).toBeUndefined();
    });
  });

  describe('confirmPayment', () => {
    test('pays, refuses or holds a payment waiting for the customer', async () => {
      const payment = await pay();

      await expect(
        gateway.confirmPayment(payment.id, 'requiresAction')
      ).resolves.toMatchObject({ status: 'requiresAction' });
      await expect(
        gateway.confirmPayment(payment.id, 'failed')
      ).resolves.toMatchObject({
        status: 'failed',
        failureCode: 'card_declined',
        nextAction: { type: 'confirm' }
      });
      const paid = await gateway.confirmPayment(payment.id);
      expect(paid).toMatchObject({
        status: 'succeeded',
        amountCaptured: 1000,
        nextAction: { type: 'none' }
      });
      expect(paid.failureCode).toBeUndefined();
      await expect(gateway.confirmPayment(payment.id)).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID',
        details: { operation: 'confirmPayment', status: 400 }
      });
      expect(types()).toEqual([
        'payment.requiresAction',
        'payment.failed',
        'payment.succeeded'
      ]);
    });

    test('saves the payment method of a payment asking for it', async () => {
      const customer = await gateway.createCustomer({});
      const saving = await pay({
        customerId: customer.id,
        savePaymentMethod: true
      });
      const other = await pay({ customerId: customer.id });

      const paid = await gateway.confirmPayment(saving.id);
      await gateway.confirmPayment(other.id);

      const methods = await gateway.listPaymentMethods(customer.id);
      expect(methods).toHaveLength(1);
      expect(paid.paymentMethodId).toBe(methods[0].id);
    });

    test('refuses a canceled payment', async () => {
      const payment = await pay();
      await gateway.cancelPayment(payment.id);

      await expect(gateway.confirmPayment(payment.id)).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID'
      });
      await expect(gateway.cancelPayment(payment.id)).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID'
      });
    });
  });

  describe('capturePayment', () => {
    test('captures the whole amount, and refuses a payment that is not authorized', async () => {
      const payment = await pay({
        captureMethod: 'manual',
        paymentMethodId: 'pm_other'
      });

      await expect(
        gateway.capturePayment(payment.id, 5000)
      ).resolves.toMatchObject({ status: 'succeeded', amountCaptured: 1000 });
      await expect(gateway.capturePayment(payment.id)).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID'
      });
      await expect(gateway.cancelPayment(payment.id)).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID'
      });
    });
  });

  describe('refundPayment', () => {
    test('refunds the remainder once per idempotency key', async () => {
      const payment = await pay({ paymentMethodId: 'pm_other' });

      const first = await gateway.refundPayment({
        paymentId: payment.id,
        idempotencyKey: 'r1'
      });
      const again = await gateway.refundPayment({
        paymentId: payment.id,
        idempotencyKey: 'r1'
      });

      expect(first).toMatchObject({ amount: 1000, status: 'succeeded' });
      expect(again.id).toBe(first.id);
      await expect(
        gateway.refundPayment({ paymentId: payment.id, idempotencyKey: 'r2' })
      ).rejects.toMatchObject({ code: 'PAYMENT_REQUEST_INVALID' });
    });

    test('refuses a refund of an unpaid payment or above the paid amount', async () => {
      const unpaid = await pay();
      const paid = await pay({ paymentMethodId: 'pm_other' });

      await expect(
        gateway.refundPayment({ paymentId: unpaid.id, idempotencyKey: 'a' })
      ).rejects.toMatchObject({ code: 'PAYMENT_REQUEST_INVALID' });
      await expect(
        gateway.refundPayment({
          paymentId: paid.id,
          amount: 1001,
          idempotencyKey: 'b'
        })
      ).rejects.toMatchObject({ code: 'PAYMENT_REQUEST_INVALID' });
    });
  });

  describe('expireCheckout', () => {
    test('closes an open checkout, which cannot be paid anymore', async () => {
      const created = await gateway.createCheckout({
        mode: 'payment',
        successUrl: 'https://app.test/success',
        cancelUrl: 'https://app.test/cancel',
        idempotencyKey: 'checkout-closed',
        amount: 100
      });

      const expired = await gateway.expireCheckout(created.id);
      const again = await gateway.expireCheckout(created.id);
      const paid = await gateway.completeCheckout(created.id);

      expect(expired).toMatchObject({ status: 'expired', url: undefined });
      expect(again).toEqual(expired);
      expect(paid).toMatchObject({ status: 'expired' });
      expect(
        gateway.events.filter((event) => event.type === 'checkout.expired')
      ).toHaveLength(1);
    });
  });

  describe('completeCheckout', () => {
    const checkout = (input: Record<string, unknown> = {}) =>
      gateway.createCheckout({
        mode: 'payment',
        successUrl: 'https://app.test/success',
        cancelUrl: 'https://app.test/cancel',
        idempotencyKey: `checkout-${Math.random()}`,
        amount: 2500,
        currency: 'EUR',
        ...input
      });

    test('pays the payment of a checkout once', async () => {
      setFakeCheckoutUrl('https://pay.test/checkout');
      const created = await checkout({ metadata: { order: '1' } });
      expect(created.url).toBe(`https://pay.test/checkout/fake/${created.id}`);
      expect(gateway.checkoutInput(created.id)).toMatchObject({
        successUrl: 'https://app.test/success'
      });

      const completed = await gateway.completeCheckout(created.id);
      const again = await gateway.completeCheckout(created.id, 'expired');

      expect(completed).toMatchObject({ status: 'complete' });
      expect(completed.url).toBeUndefined();
      expect(again).toEqual(completed);
      await expect(
        gateway.getPayment(completed.paymentId!)
      ).resolves.toMatchObject({
        status: 'succeeded',
        amount: 2500,
        currency: 'EUR',
        metadata: { order: '1' }
      });
      expect(types()).toEqual(['payment.succeeded', 'checkout.complete']);
    });

    test('pays a checkout without an amount or a currency', async () => {
      const created = await checkout({
        amount: undefined,
        currency: undefined,
        captureMethod: 'manual'
      });

      const completed = await gateway.completeCheckout(created.id);

      await expect(
        gateway.getPayment(completed.paymentId!)
      ).resolves.toMatchObject({
        status: 'authorized',
        amount: 0,
        currency: 'USD'
      });
    });

    test('expires a checkout left unpaid', async () => {
      const created = await checkout();

      const expired = await gateway.completeCheckout(created.id, 'expired');

      expect(expired).toMatchObject({ status: 'expired' });
      expect(expired.paymentId).toBeUndefined();
      expect(types()).toEqual(['checkout.expired']);
    });

    test('subscribes the customer of a subscription checkout', async () => {
      const price = gateway.addPrice({ id: 'price_pro', amount: 900 });
      await expect(
        checkout({ mode: 'subscription', priceId: 'missing' })
      ).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID',
        details: { status: 404 }
      });
      await expect(checkout({ mode: 'subscription' })).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID'
      });
      const customer = await gateway.createCustomer({});
      const anonymous = await checkout({
        mode: 'subscription',
        priceId: price.id,
        quantity: 2
      });
      const known = await checkout({
        mode: 'subscription',
        priceId: price.id,
        customerId: customer.id,
        trialDays: 7
      });

      const first = await gateway.completeCheckout(anonymous.id);
      const second = await gateway.completeCheckout(known.id);

      expect(first.customerId).toEqual(expect.any(String));
      await expect(
        gateway.getSubscription(first.subscriptionId!)
      ).resolves.toMatchObject({ status: 'active', quantity: 2 });
      expect(second.customerId).toBe(customer.id);
      await expect(
        gateway.getSubscription(second.subscriptionId!)
      ).resolves.toMatchObject({
        status: 'trialing',
        trialEnd: expect.any(Date)
      });
    });
  });

  describe('confirmSetup', () => {
    test('saves a card to the customer of the setup', async () => {
      const customer = await gateway.createCustomer({});
      const setup = await gateway.createSetup(customer.id);

      const method = await gateway.confirmSetup(setup.id);

      expect(method).toMatchObject({
        type: 'card',
        brand: 'visa',
        last4: '4242',
        customerId: customer.id
      });
      await expect(gateway.confirmSetup('missing')).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID'
      });
      await expect(gateway.createSetup('missing')).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID'
      });
    });
  });

  describe('subscriptions', () => {
    const subscribe = async (input: Record<string, unknown> = {}) => {
      const customer = await gateway.createCustomer({});
      const price = gateway.addPrice({ amount: 1500, currency: 'EUR' });
      const subscription = await gateway.createSubscription({
        customerId: customer.id,
        priceId: price.id,
        idempotencyKey: `sub-${Math.random()}`,
        ...input
      });
      return { customer, price, subscription };
    };

    test('waits for the first payment of a customer without a payment method', async () => {
      const { subscription } = await subscribe({ quantity: 2 });
      expect(subscription).toMatchObject({
        status: 'incomplete',
        nextAction: { type: 'confirm' }
      });
      const invoice = await gateway.getInvoice(subscription.latestInvoiceId!);
      expect(invoice).toMatchObject({
        status: 'open',
        amountDue: 3000,
        currency: 'EUR',
        attemptCount: 0
      });

      await gateway.confirmPayment(invoice.paymentId!, 'failed');
      await expect(
        gateway.getSubscription(subscription.id)
      ).resolves.toMatchObject({ status: 'incomplete' });
      await gateway.confirmPayment(invoice.paymentId!, 'requiresAction');
      await gateway.confirmPayment(invoice.paymentId!);

      await expect(
        gateway.getSubscription(subscription.id)
      ).resolves.toMatchObject({
        status: 'active',
        nextAction: { type: 'none' }
      });
      await expect(gateway.getInvoice(invoice.id)).resolves.toMatchObject({
        status: 'paid',
        amountPaid: 3000,
        attemptCount: 3
      });
      expect(types()).toEqual([
        'subscription.created',
        'payment.failed',
        'invoice.payment_failed',
        'payment.requiresAction',
        'payment.succeeded',
        'invoice.paid',
        'subscription.updated'
      ]);
    });

    test('charges the default payment method of the customer', async () => {
      const customer = await gateway.createCustomer({});
      const first = await gateway.attachPaymentMethod(customer.id);
      const second = await gateway.attachPaymentMethod(customer.id, {
        last4: '0005'
      });
      await gateway.setDefaultPaymentMethod(customer.id, second.id);
      const price = gateway.addPrice();

      const subscription = await gateway.createSubscription({
        customerId: customer.id,
        priceId: price.id,
        idempotencyKey: 'sub-default'
      });

      expect(subscription.status).toBe('active');
      const invoice = await gateway.getInvoice(subscription.latestInvoiceId!);
      await expect(
        gateway.getPayment(invoice.paymentId!)
      ).resolves.toMatchObject({
        paymentMethodId: second.id,
        subscriptionId: subscription.id,
        invoiceId: invoice.id
      });
      expect(first.id).not.toBe(second.id);
      await expect(
        gateway.setDefaultPaymentMethod(customer.id, 'missing')
      ).rejects.toMatchObject({ code: 'PAYMENT_REQUEST_INVALID' });
    });

    test('starts a trial of the input or of the price, and announces its end', async () => {
      const { subscription } = await subscribe({ trialDays: 14 });
      const customer = await gateway.createCustomer({});
      const price = gateway.addPrice({ trialDays: 3, interval: 'year' });
      const priced = await gateway.createSubscription({
        customerId: customer.id,
        priceId: price.id,
        idempotencyKey: 'sub-trial'
      });

      await gateway.announceTrialEnd(subscription.id);

      expect(subscription).toMatchObject({
        status: 'trialing',
        nextAction: { type: 'none' }
      });
      expect(subscription.trialEnd).toEqual(subscription.currentPeriodEnd);
      expect(subscription.latestInvoiceId).toBeUndefined();
      expect(priced.status).toBe('trialing');
      expect(gateway.events.at(-1)).toMatchObject({
        type: 'subscription.trial_will_end',
        data: { kind: 'subscription', trialWillEnd: true }
      });
    });

    test('renews a subscription, paid or past due', async () => {
      const { customer, subscription } = await subscribe({ trialDays: 7 });
      const end = subscription.currentPeriodEnd!;

      const renewed = await gateway.renewSubscription(subscription.id);
      expect(renewed).toMatchObject({
        status: 'active',
        currentPeriodStart: end
      });
      expect(renewed.trialEnd).toBeUndefined();
      expect(renewed.currentPeriodEnd!.getTime() - end.getTime()).toBe(
        30 * 86_400_000
      );
      await expect(
        gateway.listPaymentMethods(customer.id)
      ).resolves.toHaveLength(1);

      const failed = await gateway.renewSubscription(subscription.id, 'failed');
      expect(failed.status).toBe('pastDue');
      await expect(
        gateway.getInvoice(failed.latestInvoiceId!)
      ).resolves.toMatchObject({
        status: 'open',
        attemptCount: 1,
        nextAttemptAt: expect.any(Date)
      });

      const recovered = await gateway.renewSubscription(subscription.id);
      expect(recovered.status).toBe('active');
      await expect(
        gateway.listPaymentMethods(customer.id)
      ).resolves.toHaveLength(1);
    });

    test('ends a subscription canceled at the end of its period', async () => {
      const { price, subscription } = await subscribe({ trialDays: 7 });
      const other = gateway.addPrice({ id: 'price_other' });

      const changed = await gateway.updateSubscription(subscription.id, {
        priceId: other.id,
        cancelAtPeriodEnd: true,
        metadata: { tier: 'pro' }
      });
      const kept = await gateway.updateSubscription(subscription.id, {});
      const ended = await gateway.renewSubscription(subscription.id);

      expect(changed).toMatchObject({
        priceId: other.id,
        quantity: 1,
        cancelAtPeriodEnd: true,
        metadata: { tier: 'pro' }
      });
      expect(price.id).not.toBe(other.id);
      expect(kept.cancelAtPeriodEnd).toBe(true);
      expect(ended).toMatchObject({
        status: 'canceled',
        endedAt: expect.any(Date)
      });
      expect(gateway.events.at(-1)!.type).toBe('subscription.deleted');
      await expect(
        gateway.updateSubscription(subscription.id, { priceId: 'missing' })
      ).rejects.toMatchObject({ code: 'PAYMENT_REQUEST_INVALID' });
    });

    test('lists the prices and opens the portal of a customer', async () => {
      const { customer, price } = await subscribe({ trialDays: 1 });

      await expect(gateway.listPrices()).resolves.toEqual([
        {
          id: price.id,
          amount: 1500,
          currency: 'EUR',
          interval: 'month',
          intervalCount: 1,
          active: true
        }
      ]);
      await expect(
        gateway.createPortalSession(customer.id, 'https://app.test/account')
      ).resolves.toEqual({ url: 'https://app.test/account' });
      await expect(
        gateway.createPortalSession('missing', 'https://app.test')
      ).rejects.toMatchObject({ code: 'PAYMENT_REQUEST_INVALID' });
    });
  });

  describe('disputePayment', () => {
    test('opens a dispute, then closes it', async () => {
      const payment = await pay({ paymentMethodId: 'pm_other' });

      await gateway.disputePayment(payment.id);
      await gateway.disputePayment(payment.id, 'lost');

      expect(gateway.events.slice(-2)).toMatchObject([
        {
          type: 'dispute.created',
          data: {
            kind: 'dispute',
            dispute: { paymentId: payment.id, amount: 1000, status: 'pending' }
          }
        },
        { type: 'dispute.closed', data: { dispute: { status: 'lost' } } }
      ]);
    });
  });

  describe('verifyWebhook', () => {
    test('returns the signed event with its dates', async () => {
      const { body, headers } = gateway.signWebhook({
        ...event,
        data: {
          kind: 'subscription',
          subscription: {
            id: 'sub_1',
            status: 'active',
            customerId: 'cus_1',
            priceId: 'price_1',
            quantity: 1,
            cancelAtPeriodEnd: false,
            livemode: false,
            nextAction: { type: 'none' },
            metadata: { tags: 'a' },
            currentPeriodEnd: new Date('2026-02-02T00:00:00.000Z')
          }
        }
      });
      expect(headers['content-type']).toBe('application/json');

      const verified = await gateway.verifyWebhook(body, headers, 60_000);

      expect(verified).toMatchObject({
        id: 'evt_1',
        occurredAt: new Date('2026-01-02T03:04:05.000Z'),
        data: {
          subscription: {
            currentPeriodEnd: new Date('2026-02-02T00:00:00.000Z'),
            metadata: { tags: 'a' }
          }
        }
      });
    });

    test('refuses a signature that is too old or of another secret', async () => {
      const old = gateway.signWebhook(event, Date.now() - 120_000);
      const other = new FakePaymentGateway({
        ...config,
        webhookSecret: 'whsec_other'
      }).signWebhook(event);
      const array = gateway.signWebhook({ ...event, data: [1] as never });

      await expect(
        gateway.verifyWebhook(old.body, old.headers, 60_000)
      ).rejects.toMatchObject({
        code: 'PAYMENT_WEBHOOK_INVALID',
        details: { gateway: 'fake', reason: 'The signature is too old' }
      });
      await expect(
        gateway.verifyWebhook(other.body, other.headers, 60_000)
      ).rejects.toMatchObject({
        details: { reason: 'The signature does not match' }
      });
      await expect(
        gateway.verifyWebhook(array.body, array.headers, 60_000)
      ).resolves.toMatchObject({ data: [1] });
    });

    test('refuses a signature without a timestamp, which never gets too old', async () => {
      const signed = gateway.signWebhook(event, NaN);
      const headers: Record<string, string> = { ...signed.headers };
      delete headers['x-fake-timestamp'];

      await expect(
        gateway.verifyWebhook(signed.body, headers, 60_000)
      ).rejects.toMatchObject({
        details: { reason: 'The signature is too old' }
      });
    });
  });

  describe('customers', () => {
    test('keeps the details an update leaves out', async () => {
      const customer = await gateway.createCustomer({
        email: 'ana@test.com',
        name: 'Ana'
      });

      await expect(gateway.updateCustomer(customer.id, {})).resolves.toEqual(
        customer
      );
      await gateway.deleteCustomer(customer.id);
      await expect(
        gateway.updateCustomer(customer.id, {})
      ).rejects.toMatchObject({ code: 'PAYMENT_REQUEST_INVALID' });
    });
  });
});
