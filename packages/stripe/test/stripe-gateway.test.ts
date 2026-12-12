import Stripe from 'stripe';
import { createLogger } from '@appweaver/common';
import { GatewayConfig, PAYMENT_METADATA_KEY } from '@appweaver/payments';
import { testPaymentGatewayContract } from '@appweaver/testing';
import { StripeGateway } from '../stripe-gateway';
import { ACTION_CARD, DECLINED_CARD, FakeStripe } from './fixtures/fake-stripe';

const logger = createLogger('payments');

const config: GatewayConfig = {
  name: 'stripe',
  driver: 'stripe',
  timeout: 5000,
  maxRetries: 0,
  countries: [],
  currencies: [],
  secretKey: 'sk_test_123',
  publicKey: 'pk_test_123',
  webhookSecret: 'whsec_test'
};

let server: FakeStripe;

/** The request of a webhook event, signed with the secret of the gateway. */
async function signed(
  gateway: StripeGateway,
  payload: string,
  timestamp?: number
) {
  return {
    body: Buffer.from(payload),
    headers: {
      'stripe-signature':
        await gateway.client.webhooks.generateTestHeaderStringAsync({
          payload,
          secret: 'whsec_test',
          timestamp
        })
    }
  };
}

beforeEach(() => {
  server = new FakeStripe();
  jest.spyOn(globalThis, 'fetch').mockImplementation(server.fetch as never);
});

afterEach(() => {
  jest.restoreAllMocks();
});

testPaymentGatewayContract('StripeGateway', () => new StripeGateway(config), {
  savedMethod: (_gateway, customerId) => server.attachCard(customerId),
  priceId: () => server.addPrice().id,
  signedWebhook: (gateway) =>
    signed(
      gateway,
      server.event('customer.deleted', { id: 'cus_1', object: 'customer' })
    )
});

describe('StripeGateway', () => {
  let gateway: StripeGateway;

  const pay = (input: Record<string, unknown> = {}) =>
    gateway.createPayment({
      amount: 1000,
      currency: 'EUR',
      captureMethod: 'automatic',
      idempotencyKey: `payment-${Math.random()}`,
      ...input
    });

  /** A customer with a saved card. */
  const withCard = async () => {
    const customer = await gateway.createCustomer({ email: 'ana@test.com' });
    return { customer, card: server.attachCard(customer.id) };
  };

  /** Normalizes a webhook event about an object. */
  const receive = async (type: string, object: Record<string, unknown>) => {
    const { body, headers } = await signed(gateway, server.event(type, object));
    return gateway.verifyWebhook(body, headers, 300_000);
  };

  beforeEach(() => {
    gateway = new StripeGateway(config);
  });

  describe('constructor', () => {
    test('fails without the secret key of the gateway', () => {
      expect(
        () => new StripeGateway({ ...config, name: 'stripeEu', secretKey: '' })
      ).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message: expect.stringContaining(
            'payments.gateways.stripeEu.secretKey (PAYMENTS_GATEWAYS_STRIPE_EU_SECRET_KEY)'
          )
        })
      );
    });

    test('calls Stripe with the secret key and the version of the SDK', async () => {
      await gateway.checkHealth();

      const [url] = server.fetch.mock.calls[0];
      const { headers } = server.last('GET', '/balance');
      expect(url).toBe('https://api.stripe.com/v1/balance');
      expect(headers.authorization).toBe('Bearer sk_test_123');
      expect(headers['stripe-version']).toEqual(expect.any(String));
      expect(headers['user-agent']).toContain('Appweaver');
    });

    test.each([
      ['http://localhost:12111', 'http://localhost:12111/v1/balance'],
      ['http://stripe.internal', 'http://stripe.internal/v1/balance'],
      ['https://stripe.internal', 'https://stripe.internal/v1/balance']
    ])('calls the API of %s', async (apiUrl, expected) => {
      gateway = new StripeGateway({
        ...config,
        apiUrl,
        apiVersion: '2026-01-01.test'
      });

      await gateway.checkHealth();

      expect(server.fetch.mock.calls[0][0]).toBe(expected);
      expect(server.last('GET', '/balance').headers['stripe-version']).toBe(
        '2026-01-01.test'
      );
    });
  });

  describe('createCustomer', () => {
    test('sends the details, the locale and the metadata', async () => {
      const customer = await gateway.createCustomer({
        email: 'ana@test.com',
        name: 'Ana',
        locale: 'hr',
        metadata: { userId: '7' }
      });
      await gateway.updateCustomer(customer.id, { locale: 'de' });
      await gateway.updateCustomer(customer.id, { name: 'Ana K.' });

      const [create, first, second] = server.requests;
      expect(customer).toEqual({
        id: customer.id,
        email: 'ana@test.com',
        name: 'Ana'
      });
      expect(create.body).toEqual({
        email: 'ana@test.com',
        name: 'Ana',
        preferred_locales: { 0: 'hr' },
        metadata: { userId: '7' }
      });
      expect(first.body).toEqual({ preferred_locales: { 0: 'de' } });
      expect(second.body).toEqual({ name: 'Ana K.' });
    });

    test('returns a customer without an email or a name', async () => {
      const customer = await gateway.createCustomer({});

      expect(customer.email).toBeUndefined();
      expect(customer.name).toBeUndefined();
    });
  });

  describe('createPayment', () => {
    test('creates a PaymentIntent the client confirms', async () => {
      const payment = await pay({
        idempotencyKey: 'payment-1',
        description: 'Order 12',
        statementDescriptor: 'ORDER 12',
        receiptEmail: 'ana@test.com',
        savePaymentMethod: true,
        metadata: { [PAYMENT_METADATA_KEY]: 'p1' }
      });

      const request = server.last('POST', '/payment_intents');
      expect(request.headers['idempotency-key']).toBe('payment-1');
      expect(request.body).toEqual({
        amount: '1000',
        currency: 'eur',
        capture_method: 'automatic',
        description: 'Order 12',
        statement_descriptor_suffix: 'ORDER 12',
        receipt_email: 'ana@test.com',
        metadata: { [PAYMENT_METADATA_KEY]: 'p1' },
        setup_future_usage: 'off_session',
        automatic_payment_methods: { enabled: 'true' },
        expand: { 0: 'latest_charge.balance_transaction', 1: 'payment_method' }
      });
      expect(payment).toMatchObject({
        status: 'pending',
        currency: 'EUR',
        nextAction: { type: 'confirm', clientSecret: `${payment.id}_secret` }
      });
      expect(payment.customerId).toBeUndefined();
      expect(payment.chargeId).toBeUndefined();
      expect(payment.fee).toBeUndefined();
      expect(payment.paymentMethod).toBeUndefined();
    });

    test('charges a saved card while the customer is away', async () => {
      const { customer, card } = await withCard();

      const payment = await pay({
        customerId: customer.id,
        paymentMethodId: card,
        offSession: true,
        returnUrl: 'https://app.test/return'
      });

      expect(server.last('POST', '/payment_intents').body).toMatchObject({
        payment_method: card,
        confirm: 'true',
        off_session: 'true',
        automatic_payment_methods: { enabled: 'true', allow_redirects: 'never' }
      });
      expect(
        server.last('POST', '/payment_intents').body.return_url
      ).toBeUndefined();
      expect(payment).toMatchObject({
        status: 'succeeded',
        amountCaptured: 1000,
        customerId: customer.id,
        paymentMethodId: card,
        paymentMethod: {
          id: card,
          type: 'card',
          brand: 'visa',
          last4: '4242',
          expMonth: 12,
          expYear: 2031,
          fingerprint: 'fp_4242',
          country: 'US',
          customerId: customer.id
        },
        chargeId: expect.stringMatching(/^ch_/),
        fee: 59,
        receiptUrl: expect.stringContaining('/receipts/')
      });
    });

    test('sends the customer of a saved card to the page of their bank', async () => {
      const payment = await pay({
        paymentMethodId: ACTION_CARD,
        returnUrl: 'https://app.test/return'
      });

      expect(server.last('POST', '/payment_intents').body).toMatchObject({
        confirm: 'true',
        return_url: 'https://app.test/return'
      });
      expect(
        server.last('POST', '/payment_intents').body.off_session
      ).toBeUndefined();
      expect(payment).toMatchObject({
        status: 'requiresAction',
        nextAction: {
          type: 'redirect',
          url: `https://hooks.stripe.test/3ds/${payment.id}`
        }
      });
    });

    test('lets the client confirm a held payment without a redirect', async () => {
      const payment = await pay({
        paymentMethodId: ACTION_CARD,
        offSession: true
      });

      expect(payment).toMatchObject({
        status: 'requiresAction',
        paymentMethodId: ACTION_CARD,
        nextAction: { type: 'confirm', clientSecret: `${payment.id}_secret` }
      });
      expect(payment.paymentMethod).toBeUndefined();
    });

    test('returns the payment of a declined card as failed', async () => {
      const payment = await pay({ paymentMethodId: DECLINED_CARD });

      expect(payment).toMatchObject({
        id: expect.stringMatching(/^pi_/),
        status: 'failed',
        failureCode: 'insufficient_funds',
        failureMessage: 'Your card has insufficient funds.',
        nextAction: { type: 'confirm' }
      });
    });

    test('throws a decline that created no payment', async () => {
      server.answers.push({
        status: 402,
        body: {
          error: {
            type: 'card_error',
            code: 'card_declined',
            decline_code: 'lost_card',
            message: 'Your card was declined.'
          }
        }
      });

      await expect(pay({ paymentMethodId: 'pm_1' })).rejects.toMatchObject({
        name: 'PaymentError',
        code: 'PAYMENT_DECLINED',
        message: expect.stringContaining('Your card was declined.'),
        details: {
          gateway: 'stripe',
          operation: 'createPayment',
          status: 402,
          providerCode: 'card_declined',
          declineCode: 'lost_card'
        },
        cause: expect.any(Stripe.errors.StripeCardError)
      });
    });
  });

  describe('getPayment', () => {
    test('reads the invoice and the subscription of a payment of Stripe', async () => {
      const { customer, card } = await withCard();
      const subscription = await gateway.createSubscription({
        customerId: customer.id,
        priceId: server.addPrice().id,
        paymentMethodId: card,
        idempotencyKey: 'sub-1'
      });
      const invoice = await gateway.getInvoice(subscription.latestInvoiceId!);

      const payment = await gateway.getPayment(invoice.paymentId!);

      expect(server.last('GET', '/invoice_payments').body).toEqual({
        payment: { type: 'payment_intent', payment_intent: invoice.paymentId },
        limit: '1',
        expand: { 0: 'data.invoice' }
      });
      expect(payment).toMatchObject({
        status: 'succeeded',
        invoiceId: invoice.id,
        subscriptionId: subscription.id
      });
    });

    test('asks for no invoice of a payment of the application', async () => {
      const { customer } = await withCard();
      const created = await pay({
        customerId: customer.id,
        metadata: { [PAYMENT_METADATA_KEY]: 'p1' }
      });
      const other = await pay({ customerId: customer.id });
      server.requests.length = 0;

      const payment = await gateway.getPayment(created.id);
      const unbilled = await gateway.getPayment(other.id);

      expect(
        server.requests.filter((request) =>
          request.path.endsWith('/invoice_payments')
        )
      ).toHaveLength(1);
      expect(payment.invoiceId).toBeUndefined();
      expect(unbilled.invoiceId).toBeUndefined();
    });

    test('skips an invoice that is deleted or not expanded', async () => {
      const { customer } = await withCard();
      const created = await pay({ customerId: customer.id });
      const invoices = [
        { id: 'in_1', object: 'invoice', deleted: true },
        'in_2',
        { id: 'in_3', object: 'invoice', parent: null }
      ];

      const payments = [];
      for (const invoice of invoices) {
        server.answers.push(
          { status: 200, body: server.intent(created.id) },
          {
            status: 200,
            body: { object: 'list', data: [{ invoice }], has_more: false }
          }
        );
        payments.push(await gateway.getPayment(created.id));
      }

      expect(payments.map((payment) => payment.invoiceId)).toEqual([
        undefined,
        undefined,
        'in_3'
      ]);
      expect(payments[2].subscriptionId).toBeUndefined();
    });

    test.each([
      ['processing', 'processing', { type: 'none' }],
      ['requires_confirmation', 'pending', { type: 'confirm' }],
      ['unknown_status', 'pending', { type: 'confirm' }]
    ])('reads a %s payment as %s', async (status, expected, nextAction) => {
      const created = await pay();
      server.intents.get(created.id)!.status = status;

      await expect(gateway.getPayment(created.id)).resolves.toMatchObject({
        status: expected,
        nextAction
      });
    });

    test('reads a payment without a client secret or metadata', async () => {
      const created = await pay();
      Object.assign(server.intents.get(created.id)!, {
        client_secret: null,
        metadata: null
      });

      await expect(gateway.getPayment(created.id)).resolves.toMatchObject({
        nextAction: { type: 'none' },
        metadata: {}
      });
    });
  });

  describe('capturePayment', () => {
    test('captures an authorized payment with its idempotency key', async () => {
      const { customer, card } = await withCard();
      const payment = await pay({
        customerId: customer.id,
        paymentMethodId: card,
        captureMethod: 'manual'
      });
      expect(payment.fee).toBeUndefined();

      const captured = await gateway.capturePayment(
        payment.id,
        undefined,
        'capture-1'
      );

      const request = server.last('POST', '/capture');
      expect(request.headers['idempotency-key']).toBe('capture-1');
      expect(request.body.amount_to_capture).toBeUndefined();
      expect(captured).toMatchObject({
        status: 'succeeded',
        amountCaptured: 1000
      });
      await expect(gateway.capturePayment(payment.id)).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID',
        message: expect.stringContaining('Stripe rejected the request'),
        details: { operation: 'capturePayment', status: 400 }
      });
    });
  });

  describe('cancelPayment', () => {
    test('refuses a payment that is paid', async () => {
      const { customer, card } = await withCard();
      const payment = await pay({
        customerId: customer.id,
        paymentMethodId: card
      });

      await expect(gateway.cancelPayment(payment.id)).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID',
        details: { operation: 'cancelPayment' }
      });
    });
  });

  describe('refundPayment', () => {
    const paid = async () => {
      const { customer, card } = await withCard();
      return pay({ customerId: customer.id, paymentMethodId: card });
    };

    test('refunds the whole payment with the reason in its metadata', async () => {
      const payment = await paid();

      const refund = await gateway.refundPayment({
        paymentId: payment.id,
        idempotencyKey: 'refund-1',
        reason: 'x'.repeat(600),
        metadata: { ticket: '9' }
      });

      const request = server.last('POST', '/refunds');
      expect(request.headers['idempotency-key']).toBe('refund-1');
      expect(request.body).toEqual({
        payment_intent: payment.id,
        metadata: { ticket: '9', reason: 'x'.repeat(500) }
      });
      expect(refund).toMatchObject({
        id: expect.stringMatching(/^re_/),
        paymentId: payment.id,
        amount: 1000,
        currency: 'EUR',
        status: 'succeeded',
        reason: 'x'.repeat(500)
      });
    });

    test('rejects an amount above what is left', async () => {
      const payment = await paid();

      await expect(
        gateway.refundPayment({
          paymentId: payment.id,
          amount: 1001,
          idempotencyKey: 'refund-2'
        })
      ).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID',
        details: { operation: 'refundPayment', param: 'amount' }
      });
      expect(server.last('POST', '/refunds').body.metadata).toBeUndefined();
    });
  });

  describe('createCheckout', () => {
    const input = {
      mode: 'payment' as const,
      successUrl: 'https://app.test/success',
      cancelUrl: 'https://app.test/cancel',
      idempotencyKey: 'checkout-1'
    };

    test('creates a session of a payment with its price', async () => {
      await gateway.createCheckout({
        ...input,
        amount: 2500,
        currency: 'EUR',
        captureMethod: 'manual',
        description: 'Order 7',
        customerId: 'cus_1',
        metadata: { order: '7' }
      });

      const request = server.last('POST', '/checkout/sessions');
      expect(request.headers['idempotency-key']).toBe('checkout-1');
      expect(request.body).toEqual({
        mode: 'payment',
        success_url: 'https://app.test/success',
        cancel_url: 'https://app.test/cancel',
        customer: 'cus_1',
        metadata: { order: '7' },
        line_items: {
          0: {
            quantity: '1',
            price_data: {
              currency: 'eur',
              unit_amount: '2500',
              product_data: { name: 'Order 7' }
            }
          }
        },
        payment_intent_data: {
          capture_method: 'manual',
          description: 'Order 7',
          metadata: { order: '7' }
        },
        adaptive_pricing: { enabled: 'false' }
      });
    });

    test('names a payment without a description or a currency', async () => {
      await gateway.createCheckout({ ...input, amount: 100 });

      expect(
        server.last('POST', '/checkout/sessions').body.line_items[0].price_data
      ).toEqual({
        currency: 'usd',
        unit_amount: '100',
        product_data: { name: 'Payment' }
      });
    });

    test('creates a session of a subscription with its trial', async () => {
      await gateway.createCheckout({
        ...input,
        mode: 'subscription',
        priceId: 'price_1',
        quantity: 3,
        trialDays: 14,
        metadata: { plan: 'pro' }
      });
      const trial = server.last('POST', '/checkout/sessions').body;
      await gateway.createCheckout({
        ...input,
        idempotencyKey: 'checkout-2',
        mode: 'subscription',
        priceId: 'price_1',
        trialDays: 0
      });
      const plain = server.last('POST', '/checkout/sessions').body;

      expect(trial).toMatchObject({
        mode: 'subscription',
        adaptive_pricing: { enabled: 'false' },
        line_items: { 0: { price: 'price_1', quantity: '3' } },
        subscription_data: {
          metadata: { plan: 'pro' },
          trial_period_days: '14'
        }
      });
      expect(trial.payment_intent_data).toBeUndefined();
      expect(plain.line_items).toEqual({
        0: { price: 'price_1', quantity: '1' }
      });
      expect(plain.subscription_data).toBeUndefined();
    });
  });

  describe('getCheckout', () => {
    test.each(['complete', 'expired'] as const)(
      'reads a session that is %s',
      async (status) => {
        const { customer } = await withCard();
        const created = await gateway.createCheckout({
          mode: 'payment',
          successUrl: 'https://app.test/success',
          cancelUrl: 'https://app.test/cancel',
          idempotencyKey: 'checkout-3',
          customerId: customer.id,
          amount: 100
        });
        Object.assign(server.sessions.get(created.id)!, {
          status,
          url: null,
          metadata: null,
          customer: { id: customer.id, object: 'customer' },
          payment_intent: 'pi_1',
          subscription: { id: 'sub_1', object: 'subscription' }
        });

        const checkout = await gateway.getCheckout(created.id);

        expect(checkout).toEqual({
          id: created.id,
          status,
          url: undefined,
          customerId: customer.id,
          paymentId: 'pi_1',
          subscriptionId: 'sub_1',
          metadata: undefined
        });
      }
    );
  });

  describe('expireCheckout', () => {
    const session = () =>
      gateway.createCheckout({
        mode: 'payment',
        successUrl: 'https://app.test/success',
        cancelUrl: 'https://app.test/cancel',
        idempotencyKey: 'checkout-4',
        amount: 100
      });

    test('expires an open session', async () => {
      const created = await session();

      const expired = await gateway.expireCheckout(created.id);

      expect(expired).toMatchObject({
        id: created.id,
        status: 'expired',
        url: undefined
      });
      expect(
        server.last('POST', `/checkout/sessions/${created.id}/expire`)
      ).toBeDefined();
    });

    test('returns a paid session as it is', async () => {
      const created = await session();
      Object.assign(server.sessions.get(created.id)!, {
        status: 'complete',
        payment_intent: 'pi_1'
      });
      const requests = server.requests.length;

      const checkout = await gateway.expireCheckout(created.id);

      expect(checkout).toMatchObject({ status: 'complete', paymentId: 'pi_1' });
      // Only read, never expired
      expect(
        server.requests.slice(requests).map(({ method }) => method)
      ).toEqual(['GET']);
    });
  });

  describe('createSetup', () => {
    test('creates a SetupIntent for later payments', async () => {
      const { customer } = await withCard();

      const setup = await gateway.createSetup(customer.id, 'setup-1');

      const request = server.last('POST', '/setup_intents');
      expect(request.headers['idempotency-key']).toBe('setup-1');
      expect(request.body).toEqual({
        customer: customer.id,
        usage: 'off_session',
        automatic_payment_methods: { enabled: 'true' }
      });
      expect(setup).toEqual({
        id: setup.id,
        status: 'pending',
        nextAction: { type: 'confirm', clientSecret: `${setup.id}_secret` },
        paymentMethodId: undefined
      });
    });

    test.each(['succeeded', 'canceled'] as const)(
      'reads a setup that is %s',
      async (status) => {
        server.answers.push({
          status: 200,
          body: {
            id: 'seti_1',
            object: 'setup_intent',
            status,
            client_secret: null,
            payment_method: { id: 'pm_1', object: 'payment_method' }
          }
        });

        await expect(gateway.createSetup('cus_1')).resolves.toEqual({
          id: 'seti_1',
          status,
          nextAction: { type: 'none' },
          paymentMethodId: 'pm_1'
        });
      }
    );
  });

  describe('listPaymentMethods', () => {
    test('lists the cards and the other methods of a customer', async () => {
      const { customer, card } = await withCard();
      server.methods.set('pm_sepa', {
        id: 'pm_sepa',
        object: 'payment_method',
        type: 'sepa_debit',
        customer: { id: customer.id, object: 'customer' }
      });
      server.attachCard(customer.id, { fingerprint: null, country: null });
      server.attachCard('cus_other');

      const methods = await gateway.listPaymentMethods(customer.id);

      expect(server.last('GET', '/payment_methods').body).toEqual({
        customer: customer.id,
        limit: '100'
      });
      expect(methods.map((method) => method.id)).toEqual([card, methods[1].id]);
      expect(methods[1].fingerprint).toBeUndefined();
      expect(methods[1].country).toBeUndefined();
      await expect(
        gateway.listPaymentMethods({ id: customer.id } as never)
      ).resolves.toEqual([]);
    });

    test('lists a method that is not a card', async () => {
      server.answers.push({
        status: 200,
        body: {
          object: 'list',
          has_more: false,
          data: [
            {
              id: 'pm_sepa',
              object: 'payment_method',
              type: 'sepa_debit',
              customer: { id: 'cus_1', object: 'customer' }
            }
          ]
        }
      });

      await expect(gateway.listPaymentMethods('cus_1')).resolves.toEqual([
        { id: 'pm_sepa', type: 'sepa_debit', customerId: 'cus_1' }
      ]);
    });

    test('sets the default payment method of the invoices', async () => {
      const { customer, card } = await withCard();

      await gateway.setDefaultPaymentMethod(customer.id, card);

      expect(server.last('POST', `/customers/${customer.id}`).body).toEqual({
        invoice_settings: { default_payment_method: card }
      });
      await expect(
        gateway.detachPaymentMethod('pm_missing')
      ).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID',
        details: { status: 404, providerCode: 'resource_missing' }
      });
    });
  });

  describe('createSubscription', () => {
    test('leaves a subscription incomplete until its first payment', async () => {
      const { customer } = await withCard();
      const price = server.addPrice({ unit_amount: 1500 });

      const subscription = await gateway.createSubscription({
        customerId: customer.id,
        priceId: price.id,
        quantity: 2,
        idempotencyKey: 'sub-1',
        metadata: { plan: 'pro' }
      });

      const request = server.last('POST', '/subscriptions');
      expect(request.headers['idempotency-key']).toBe('sub-1');
      expect(request.body).toEqual({
        customer: customer.id,
        items: { 0: { price: price.id, quantity: '2' } },
        payment_behavior: 'allow_incomplete',
        payment_settings: { save_default_payment_method: 'on_subscription' },
        metadata: { plan: 'pro' },
        expand: { 0: 'latest_invoice.confirmation_secret' }
      });
      expect(subscription).toMatchObject({
        status: 'incomplete',
        quantity: 2,
        nextAction: {
          type: 'confirm',
          clientSecret: expect.stringMatching(/^pi_.*_secret$/)
        },
        latestInvoiceId: expect.stringMatching(/^in_/)
      });
      await expect(
        gateway.getInvoice(subscription.latestInvoiceId!)
      ).resolves.toMatchObject({
        status: 'open',
        amountDue: 3000,
        amountPaid: 0,
        currency: 'USD',
        attemptCount: 0,
        number: expect.stringMatching(/^TEST-/),
        periodStart: expect.any(Date),
        periodEnd: expect.any(Date),
        hostedUrl: expect.stringContaining('invoice.stripe.test'),
        pdfUrl: expect.stringContaining('/pdf')
      });
    });

    test('charges the default card of the customer', async () => {
      const { customer, card } = await withCard();
      await gateway.setDefaultPaymentMethod(customer.id, card);

      const subscription = await gateway.createSubscription({
        customerId: customer.id,
        priceId: server.addPrice().id,
        idempotencyKey: 'sub-2'
      });

      expect(subscription).toMatchObject({
        status: 'active',
        nextAction: { type: 'none' }
      });
    });

    test('starts a trial without an invoice', async () => {
      const { customer } = await withCard();

      const subscription = await gateway.createSubscription({
        customerId: customer.id,
        priceId: server.addPrice().id,
        trialDays: 7,
        idempotencyKey: 'sub-3'
      });

      expect(server.last('POST', '/subscriptions').body.trial_period_days).toBe(
        '7'
      );
      expect(subscription).toMatchObject({
        status: 'trialing',
        nextAction: { type: 'none' },
        trialEnd: expect.any(Date)
      });
      expect(subscription.latestInvoiceId).toBeUndefined();
      expect(subscription.canceledAt).toBeUndefined();
    });

    test('rejects a price the account does not have', async () => {
      const { customer } = await withCard();

      await expect(
        gateway.createSubscription({
          customerId: customer.id,
          priceId: 'price_missing',
          idempotencyKey: 'sub-4'
        })
      ).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID',
        details: { operation: 'createSubscription', param: 'id' }
      });
    });
  });

  describe('getSubscription', () => {
    test.each([
      ['past_due', 'pastDue'],
      ['incomplete_expired', 'canceled'],
      ['unpaid', 'unpaid'],
      ['paused', 'paused'],
      ['something_new', 'incomplete']
    ])('reads a %s subscription as %s', async (status, expected) => {
      const { customer, card } = await withCard();
      const created = await gateway.createSubscription({
        customerId: customer.id,
        priceId: server.addPrice().id,
        paymentMethodId: card,
        idempotencyKey: 'sub-5'
      });
      server.subscriptions.get(created.id)!.status = status;

      await expect(gateway.getSubscription(created.id)).resolves.toMatchObject({
        status: expected
      });
    });

    test('reads a subscription without an item or a customer', async () => {
      server.answers.push({
        status: 200,
        body: {
          id: 'sub_1',
          object: 'subscription',
          status: 'incomplete',
          customer: null,
          cancel_at_period_end: false,
          livemode: true,
          metadata: null,
          latest_invoice: 'in_1',
          items: { object: 'list', data: [] }
        }
      });

      await expect(gateway.getSubscription('sub_1')).resolves.toEqual({
        id: 'sub_1',
        status: 'incomplete',
        customerId: '',
        priceId: '',
        quantity: 1,
        cancelAtPeriodEnd: false,
        livemode: true,
        nextAction: { type: 'none' },
        metadata: {},
        currentPeriodStart: undefined,
        currentPeriodEnd: undefined,
        trialEnd: undefined,
        canceledAt: undefined,
        endedAt: undefined,
        latestInvoiceId: 'in_1'
      });
    });
  });

  describe('updateSubscription', () => {
    const subscribe = async () => {
      const { customer, card } = await withCard();
      const subscription = await gateway.createSubscription({
        customerId: customer.id,
        priceId: server.addPrice().id,
        paymentMethodId: card,
        idempotencyKey: 'sub-6'
      });
      server.requests.length = 0;
      return subscription;
    };

    test('changes the price of the item without a proration', async () => {
      const subscription = await subscribe();
      const price = server.addPrice({ unit_amount: 2000 });

      const changed = await gateway.updateSubscription(subscription.id, {
        priceId: price.id,
        prorate: false
      });

      expect(server.requests.map((request) => request.method)).toEqual([
        'GET',
        'POST'
      ]);
      expect(server.requests[1].body).toEqual({
        items: { 0: { id: expect.stringMatching(/^si_/), price: price.id } },
        proration_behavior: 'none',
        expand: { 0: 'latest_invoice.confirmation_secret' }
      });
      expect(changed).toMatchObject({ priceId: price.id, quantity: 1 });
    });

    test('prorates a changed quantity', async () => {
      const subscription = await subscribe();

      await gateway.updateSubscription(subscription.id, { quantity: 4 });

      expect(server.requests[1].body).toMatchObject({
        items: { 0: { quantity: '4' } },
        proration_behavior: 'create_prorations'
      });
    });

    test('changes what is not of the item in one request', async () => {
      const subscription = await subscribe();

      const changed = await gateway.updateSubscription(subscription.id, {
        cancelAtPeriodEnd: false,
        paymentMethodId: 'pm_2',
        metadata: { tier: 'pro' }
      });

      expect(server.requests).toHaveLength(1);
      expect(server.requests[0].body).toEqual({
        cancel_at_period_end: 'false',
        default_payment_method: 'pm_2',
        metadata: { tier: 'pro' },
        expand: { 0: 'latest_invoice.confirmation_secret' }
      });
      expect(changed).toMatchObject({
        cancelAtPeriodEnd: false,
        metadata: { tier: 'pro' }
      });
    });
  });

  describe('getInvoice', () => {
    test('reads an invoice without a status, a payment or a subscription', async () => {
      server.answers.push({
        status: 200,
        body: {
          id: 'in_1',
          object: 'invoice',
          status: null,
          customer: null,
          amount_due: 500,
          amount_paid: 0,
          currency: 'eur',
          attempt_count: 2,
          livemode: false,
          parent: null,
          number: null,
          period_start: 0,
          period_end: 0,
          next_payment_attempt: 1_780_000_000,
          hosted_invoice_url: null,
          invoice_pdf: null
        }
      });

      await expect(gateway.getInvoice('in_1')).resolves.toEqual({
        id: 'in_1',
        status: 'draft',
        customerId: '',
        amountDue: 500,
        amountPaid: 0,
        currency: 'EUR',
        attemptCount: 2,
        livemode: false,
        subscriptionId: undefined,
        paymentId: undefined,
        number: undefined,
        periodStart: undefined,
        periodEnd: undefined,
        nextAttemptAt: new Date(1_780_000_000_000),
        hostedUrl: undefined,
        pdfUrl: undefined
      });
      expect(server.last('GET', '/invoices/in_1').body).toEqual({
        expand: { 0: 'payments' }
      });
    });
  });

  describe('listPrices', () => {
    test('lists the recurring prices with the name of their product', async () => {
      server.addPrice({
        id: 'price_pro',
        lookup_key: 'pro',
        unit_amount: 2900,
        currency: 'eur',
        recurring: {
          interval: 'year',
          interval_count: 1,
          trial_period_days: 14
        }
      });
      server.addPrice({
        id: 'price_named',
        nickname: 'Team',
        product: 'prod_2'
      });
      server.addPrice({ id: 'price_plain', product: 'prod_3', active: false });
      server.addPrice({
        id: 'price_deleted',
        product: { id: 'prod_4', deleted: true }
      });
      server.addPrice({ id: 'price_metered', unit_amount: null });
      server.addPrice({ id: 'price_once', recurring: null });
      server.addPrice({
        id: 'price_odd',
        recurring: { interval: 'decade', interval_count: 1 }
      });

      const prices = await gateway.listPrices();

      expect(server.last('GET', '/prices').body).toEqual({
        type: 'recurring',
        limit: '100',
        expand: { 0: 'data.product' }
      });
      expect(prices).toEqual([
        {
          id: 'price_pro',
          amount: 2900,
          currency: 'EUR',
          interval: 'year',
          intervalCount: 1,
          active: true,
          key: 'pro',
          name: 'Pro plan',
          trialDays: 14
        },
        {
          id: 'price_named',
          amount: 1000,
          currency: 'USD',
          interval: 'month',
          intervalCount: 1,
          active: true,
          key: undefined,
          name: 'Team',
          trialDays: undefined
        },
        expect.objectContaining({
          id: 'price_plain',
          active: false,
          name: undefined
        }),
        expect.objectContaining({ id: 'price_deleted', name: undefined })
      ]);
    });
  });

  describe('verifyWebhook', () => {
    test('refuses every webhook of a gateway without a secret', async () => {
      const error = jest.spyOn(logger, 'error').mockImplementation();
      const { body, headers } = await signed(
        gateway,
        server.event('customer.deleted', { id: 'cus_1' })
      );
      gateway = new StripeGateway({ ...config, webhookSecret: undefined });

      await expect(
        gateway.verifyWebhook(body, headers, 300_000)
      ).rejects.toMatchObject({
        code: 'PAYMENT_WEBHOOK_INVALID',
        details: {
          gateway: 'stripe',
          reason: 'No webhook secret is configured'
        }
      });
      expect(error).toHaveBeenCalledWith(
        { gateway: 'stripe' },
        expect.stringContaining('PAYMENTS_GATEWAYS_STRIPE_WEBHOOK_SECRET')
      );
    });

    test('refuses a signature of another secret or one too old', async () => {
      const payload = server.event('customer.deleted', { id: 'cus_1' });
      const old = await signed(
        gateway,
        payload,
        Math.floor(Date.now() / 1000) - 600
      );
      const other = await gateway.client.webhooks.generateTestHeaderStringAsync(
        { payload, secret: 'whsec_other' }
      );

      await expect(
        gateway.verifyWebhook(old.body, old.headers, 300_000)
      ).rejects.toMatchObject({
        code: 'PAYMENT_WEBHOOK_INVALID',
        details: { reason: expect.stringContaining('tolerance') }
      });
      await expect(
        gateway.verifyWebhook(old.body, { 'stripe-signature': other }, 300_000)
      ).rejects.toMatchObject({ code: 'PAYMENT_WEBHOOK_INVALID' });
      await expect(
        gateway.verifyWebhook(old.body, { 'stripe-signature': [] }, 300_000)
      ).rejects.toMatchObject({
        details: { reason: 'The Stripe-Signature header is missing' }
      });
    });

    test('reads the signature of a repeated header', async () => {
      const { body, headers } = await signed(
        gateway,
        server.event(
          'customer.deleted',
          { id: 'cus_9', object: 'customer' },
          {
            livemode: true
          }
        )
      );

      const event = await gateway.verifyWebhook(
        body,
        { 'stripe-signature': [headers['stripe-signature'], 'other'] },
        100
      );

      expect(event).toEqual({
        id: expect.stringMatching(/^evt_/),
        type: 'customer.deleted',
        occurredAt: new Date(1_780_000_000_000),
        livemode: true,
        data: { kind: 'customer', customerId: 'cus_9', deleted: true }
      });
    });

    test('ignores an event of a connected account, whose objects are not the ones of the gateway', async () => {
      const { body, headers } = await signed(
        gateway,
        server.event(
          'payment_intent.succeeded',
          {
            id: 'pi_connected',
            object: 'payment_intent',
            status: 'succeeded',
            amount: 1000,
            currency: 'eur',
            metadata: { [PAYMENT_METADATA_KEY]: 'pay_1' }
          },
          { account: 'acct_other' }
        )
      );
      server.requests.length = 0;

      const event = await gateway.verifyWebhook(body, headers, 300_000);

      expect(event.data).toEqual({ kind: 'ignored' });
      expect(server.requests).toHaveLength(0);
    });

    test.each([
      'payment_intent.succeeded',
      'payment_intent.payment_failed',
      'payment_intent.canceled',
      'payment_intent.processing',
      'payment_intent.requires_action',
      'payment_intent.amount_capturable_updated'
    ])('normalizes the payment of %s', async (type) => {
      const { customer, card } = await withCard();
      const payment = await pay({
        customerId: customer.id,
        paymentMethodId: card
      });
      server.requests.length = 0;

      const event = await receive(type, server.intent(payment.id, false));

      expect(event.data).toMatchObject({
        kind: 'payment',
        payment: {
          id: payment.id,
          status: 'succeeded',
          amount: 1000,
          currency: 'EUR',
          customerId: customer.id,
          paymentMethodId: card,
          chargeId: expect.stringMatching(/^ch_/),
          amountRefunded: 0
        }
      });
      expect((event.data as any).payment.fee).toBeUndefined();
      expect((event.data as any).payment.paymentMethod).toBeUndefined();
      expect(server.requests).toHaveLength(0);
    });

    test('normalizes a failed payment with the code of its error', async () => {
      const created = await pay();
      const intent = {
        ...server.intent(created.id, false),
        customer: { id: 'cus_1', object: 'customer' },
        last_payment_error: {
          type: 'card_error',
          code: 'expired_card',
          message: 'Your card has expired.'
        }
      };

      const event = await receive('payment_intent.payment_failed', intent);

      expect(event.data).toMatchObject({
        payment: {
          status: 'failed',
          customerId: 'cus_1',
          failureCode: 'expired_card',
          failureMessage: 'Your card has expired.',
          nextAction: { type: 'confirm' }
        }
      });
    });

    test.each([
      ['refund.created', 'succeeded', 'succeeded'],
      ['refund.updated', 'pending', 'pending'],
      ['refund.failed', 'failed', 'failed'],
      ['refund.updated', 'canceled', 'canceled'],
      ['refund.updated', null, 'pending']
    ])(
      'normalizes the refund of %s that is %s',
      async (type, status, expected) => {
        const event = await receive(type, {
          id: 're_1',
          object: 'refund',
          amount: 400,
          currency: 'eur',
          status,
          payment_intent: { id: 'pi_1', object: 'payment_intent' },
          reason: 'requested_by_customer',
          failure_reason:
            status === 'failed' ? 'lost_or_stolen_card' : undefined,
          metadata: null
        });

        expect(event.data).toEqual({
          kind: 'refund',
          refund: {
            id: 're_1',
            paymentId: 'pi_1',
            amount: 400,
            currency: 'EUR',
            status: expected,
            reason: 'requested_by_customer',
            failureReason:
              status === 'failed' ? 'lost_or_stolen_card' : undefined
          }
        });
      }
    );

    test('ignores a refund or a dispute of a charge without a payment', async () => {
      const refund = await receive('refund.created', {
        id: 're_1',
        object: 'refund',
        amount: 400,
        currency: 'eur',
        status: 'succeeded',
        payment_intent: null
      });
      const dispute = await receive('charge.dispute.created', {
        id: 'dp_1',
        object: 'dispute',
        amount: 400,
        currency: 'eur',
        status: 'needs_response',
        payment_intent: null
      });

      expect(refund.data).toEqual({ kind: 'ignored' });
      expect(dispute.data).toEqual({ kind: 'ignored' });
    });

    test.each([
      ['charge.dispute.created', 'needs_response', 'pending'],
      ['charge.dispute.updated', 'under_review', 'pending'],
      ['charge.dispute.funds_withdrawn', 'needs_response', 'pending'],
      ['charge.dispute.funds_reinstated', 'won', 'won'],
      ['charge.dispute.closed', 'warning_closed', 'won'],
      ['charge.dispute.closed', 'prevented', 'won'],
      ['charge.dispute.closed', 'lost', 'lost']
    ])(
      'normalizes the dispute of %s that is %s',
      async (type, status, expected) => {
        const event = await receive(type, {
          id: 'dp_1',
          object: 'dispute',
          amount: 1000,
          currency: 'usd',
          status,
          reason: 'fraudulent',
          payment_intent: 'pi_1'
        });

        expect(event.data).toEqual({
          kind: 'dispute',
          dispute: {
            id: 'dp_1',
            paymentId: 'pi_1',
            amount: 1000,
            currency: 'USD',
            status: expected,
            reason: 'fraudulent'
          }
        });
      }
    );

    test.each([
      ['payment_method.attached', undefined],
      ['payment_method.updated', undefined],
      ['payment_method.automatically_updated', undefined],
      ['payment_method.detached', true]
    ])('normalizes the payment method of %s', async (type, detached) => {
      const { customer, card } = await withCard();

      const event = await receive(type, server.methods.get(card)!);

      expect(event.data).toMatchObject({
        kind: 'paymentMethod',
        paymentMethod: { id: card, last4: '4242', customerId: customer.id }
      });
      expect((event.data as any).detached).toBe(detached);
    });

    test.each([
      ['customer.subscription.created', undefined],
      ['customer.subscription.updated', undefined],
      ['customer.subscription.deleted', undefined],
      ['customer.subscription.paused', undefined],
      ['customer.subscription.resumed', undefined],
      ['customer.subscription.trial_will_end', true]
    ])('normalizes the subscription of %s', async (type, trialWillEnd) => {
      const { customer, card } = await withCard();
      const created = await gateway.createSubscription({
        customerId: customer.id,
        priceId: server.addPrice({ id: 'price_pro' }).id,
        paymentMethodId: card,
        idempotencyKey: 'sub-7'
      });

      const event = await receive(type, {
        ...server.subscriptions.get(created.id)!,
        canceled_at: 1_780_000_100,
        ended_at: 1_780_000_200
      });

      expect(event.data).toMatchObject({
        kind: 'subscription',
        subscription: {
          id: created.id,
          status: 'active',
          customerId: customer.id,
          priceId: 'price_pro',
          latestInvoiceId: created.latestInvoiceId,
          canceledAt: new Date(1_780_000_100_000),
          endedAt: new Date(1_780_000_200_000)
        }
      });
      expect((event.data as any).trialWillEnd).toBe(trialWillEnd);
    });

    test.each([
      'invoice.finalized',
      'invoice.paid',
      'invoice.payment_failed',
      'invoice.voided',
      'invoice.marked_uncollectible'
    ])('normalizes the invoice of %s', async (type) => {
      const { customer, card } = await withCard();
      const subscription = await gateway.createSubscription({
        customerId: customer.id,
        priceId: server.addPrice().id,
        paymentMethodId: card,
        idempotencyKey: 'sub-8'
      });
      const invoice = server.invoices.get(subscription.latestInvoiceId!)!;

      const event = await receive(type, invoice);
      const orphan = await receive(type, { ...invoice, customer: null });

      expect(event.data).toMatchObject({
        kind: 'invoice',
        invoice: {
          id: invoice.id,
          status: 'paid',
          customerId: customer.id,
          subscriptionId: subscription.id,
          paymentId: expect.stringMatching(/^pi_/)
        }
      });
      expect(orphan.data).toEqual({ kind: 'ignored' });
    });

    test.each([
      'checkout.session.completed',
      'checkout.session.expired',
      'checkout.session.async_payment_succeeded',
      'checkout.session.async_payment_failed'
    ])('normalizes the checkout of %s', async (type) => {
      const event = await receive(type, {
        id: 'cs_1',
        object: 'checkout.session',
        status: 'complete',
        url: null,
        customer: 'cus_1',
        payment_intent: 'pi_1',
        subscription: null,
        metadata: { order: '7' }
      });

      expect(event.data).toEqual({
        kind: 'checkout',
        checkout: {
          id: 'cs_1',
          status: 'complete',
          url: undefined,
          customerId: 'cus_1',
          paymentId: 'pi_1',
          subscriptionId: undefined,
          metadata: { order: '7' }
        }
      });
    });

    test('ignores the events the payments do nothing with', async () => {
      const event = await receive('charge.succeeded', {
        id: 'ch_1',
        object: 'charge'
      });

      expect(event).toMatchObject({
        type: 'charge.succeeded',
        data: { kind: 'ignored' }
      });
    });
  });

  describe('minor units', () => {
    test('sends ISK and UGX with two decimals and reads them back without', async () => {
      const { customer, card } = await withCard();

      const payment = await pay({
        amount: 5,
        currency: 'ISK',
        customerId: customer.id,
        paymentMethodId: card
      });
      const sent = server.last('POST', '/payment_intents').body.amount;
      const refund = await gateway.refundPayment({
        paymentId: payment.id,
        amount: 2,
        currency: 'ISK',
        idempotencyKey: 'refund-isk'
      });
      const refunded = server.last('POST', '/refunds').body.amount;

      expect(sent).toBe('500');
      expect(payment).toMatchObject({
        amount: 5,
        currency: 'ISK',
        amountCaptured: 5,
        fee: 1
      });
      expect(refunded).toBe('200');
      expect(refund).toMatchObject({ amount: 2, currency: 'ISK' });
      await expect(gateway.getPayment(payment.id)).resolves.toMatchObject({
        amountRefunded: 2
      });
    });

    test('reads the currency of a payment to capture or refund an amount of it', async () => {
      const { customer, card } = await withCard();
      const payment = await pay({
        amount: 3000,
        currency: 'UGX',
        customerId: customer.id,
        paymentMethodId: card,
        captureMethod: 'manual'
      });

      const captured = await gateway.capturePayment(payment.id, 2000);
      const capture = server.last('POST', '/capture').body.amount_to_capture;
      await gateway.refundPayment({
        paymentId: payment.id,
        amount: 500,
        idempotencyKey: 'refund-ugx'
      });

      expect(capture).toBe('200000');
      expect(captured).toMatchObject({ amount: 3000, amountCaptured: 2000 });
      expect(server.last('POST', '/refunds').body.amount).toBe('50000');
    });

    test('sends MGA without decimals, refusing an amount with some', async () => {
      const payment = await pay({ amount: 1500, currency: 'MGA' });
      const sent = server.last('POST', '/payment_intents').body.amount;
      const requests = server.requests.length;

      await expect(
        pay({ amount: 1550, currency: 'MGA' })
      ).rejects.toMatchObject({
        code: 'PAYMENT_AMOUNT_INVALID',
        message: 'Stripe takes MGA amounts without decimals, not 15.5 MGA',
        details: { amount: 1550, currency: 'MGA' }
      });
      expect(sent).toBe('15');
      expect(payment).toMatchObject({ amount: 1500, currency: 'MGA' });
      expect(server.requests).toHaveLength(requests);
    });

    test('sends the price of a checkout page in the units of Stripe', async () => {
      await gateway.createCheckout({
        mode: 'payment',
        successUrl: 'https://app.test/success',
        cancelUrl: 'https://app.test/cancel',
        idempotencyKey: 'checkout-isk',
        amount: 990,
        currency: 'ISK'
      });

      expect(
        server.last('POST', '/checkout/sessions').body.line_items[0].price_data
          .unit_amount
      ).toBe('99000');
    });

    test('sends no price of a checkout page without an amount', async () => {
      await gateway.createCheckout({
        mode: 'payment',
        successUrl: 'https://app.test/success',
        cancelUrl: 'https://app.test/cancel',
        idempotencyKey: 'checkout-none',
        currency: 'ISK'
      });

      expect(
        server.last('POST', '/checkout/sessions').body.line_items[0].price_data
      ).toEqual({ currency: 'isk', product_data: { name: 'Payment' } });
    });

    test('reads the prices, the invoices and the disputes in the ISO units', async () => {
      server.addPrice({ id: 'price_isk', currency: 'isk', unit_amount: 99000 });
      const invoice = await receive('invoice.paid', {
        id: 'in_1',
        object: 'invoice',
        status: 'paid',
        customer: 'cus_1',
        amount_due: 25,
        amount_paid: 25,
        currency: 'mga',
        attempt_count: 1,
        livemode: false
      });
      const dispute = await receive('charge.dispute.created', {
        id: 'dp_1',
        object: 'dispute',
        amount: 300000,
        currency: 'ugx',
        status: 'needs_response',
        payment_intent: 'pi_1'
      });

      await expect(gateway.listPrices()).resolves.toMatchObject([
        { id: 'price_isk', amount: 990, currency: 'ISK' }
      ]);
      expect(invoice.data).toMatchObject({
        kind: 'invoice',
        invoice: { amountDue: 2500, amountPaid: 2500, currency: 'MGA' }
      });
      expect(dispute.data).toMatchObject({
        kind: 'dispute',
        dispute: { amount: 3000, currency: 'UGX' }
      });
    });
  });

  describe('checkHealth', () => {
    test('reports a refused key as unhealthy', async () => {
      server.answers.push({
        status: 401,
        body: {
          error: { type: 'invalid_request_error', message: 'Invalid API Key' }
        }
      });

      await expect(gateway.checkHealth()).resolves.toEqual({
        success: false,
        message: expect.stringContaining('Invalid API Key')
      });
      await expect(gateway.checkHealth()).resolves.toEqual({ success: true });
    });
  });

  describe('errors', () => {
    const fail = (status: number, error: Record<string, unknown>) => {
      server.answers.push({ status, body: { error } });
      return gateway.createCustomer({});
    };

    test.each([
      [429, { type: 'rate_limit_error', message: 'Too many requests' }],
      [500, { type: 'api_error', message: 'Something went wrong' }],
      [503, { type: 'api_error', message: 'Unavailable' }]
    ])('reports a %s answer as unavailable', async (status, error) => {
      await expect(fail(status, error)).rejects.toMatchObject({
        code: 'PAYMENT_GATEWAY_UNAVAILABLE',
        message: expect.stringContaining('Stripe createCustomer failed'),
        details: { gateway: 'stripe', operation: 'createCustomer', status }
      });
    });

    test('reports a broken connection as unavailable', async () => {
      server.networkError = new TypeError('fetch failed');

      await expect(gateway.createCustomer({})).rejects.toMatchObject({
        code: 'PAYMENT_GATEWAY_UNAVAILABLE',
        cause: expect.any(Stripe.errors.StripeConnectionError)
      });
    });

    test.each([
      [401, { type: 'invalid_request_error', message: 'Invalid API Key' }],
      [403, { type: 'invalid_request_error', message: 'Not permitted' }]
    ])(
      'reports a %s answer as a failure of the gateway',
      async (status, error) => {
        await expect(fail(status, error)).rejects.toMatchObject({
          code: 'PAYMENT_GATEWAY_FAILED',
          details: { status, providerCode: expect.any(String) }
        });
      }
    );

    test('reports a reused idempotency key as an invalid request', async () => {
      await expect(
        fail(400, {
          type: 'idempotency_error',
          message: 'Keys for idempotent requests can only be used once'
        })
      ).rejects.toMatchObject({
        code: 'PAYMENT_REQUEST_INVALID',
        cause: expect.any(Stripe.errors.StripeIdempotencyError)
      });
    });

    test('throws an error that is not of Stripe as it is', async () => {
      const error = new Error('unexpected');
      jest.spyOn(gateway.client.customers, 'create').mockRejectedValue(error);

      await expect(gateway.createCustomer({})).rejects.toBe(error);
    });
  });
});
