import {
  configOverrides,
  createLogger,
  TemplateEngine
} from '@appweaver/common';
import { define, EmailService } from '@appweaver/core';
import { HandlebarsTemplateEngine } from '@appweaver/handlebars';
import { resetContext } from '@appweaver/testing';
import { FAKE_ACTION_METHOD } from '../../gateway/fake-gateway';
import { sendPaymentEmail } from '../../service/payment-emails';
import { onPaymentEvent } from '../../service/payment-handlers';
import { PaymentEvent, PaymentEventType } from '../../types';
import {
  clearPaymentOverrides,
  PaymentsApp,
  usePayments
} from '../fixtures/payments-app';

const logger = createLogger('payments');

describe('sendPaymentEmail', () => {
  let app: PaymentsApp;
  let received: PaymentEvent[];
  let stop: () => void;
  let sendEmail: jest.Mock;

  const event = (type: PaymentEventType) =>
    received.filter((entry) => entry.type === type).at(-1)!;

  /** A user subscribed to a plan with a saved card, and the events of it. */
  const subscribed = async (trialDays?: number) => {
    app.gateway.addPrice({ id: 'price_pro', key: 'pro', name: 'Pro' });
    await app.subscriptions.syncPlans();
    const customer = await app.payments.ensureCustomer({
      userId: 1,
      email: 'ana@test.com'
    });
    await app.gateway.attachPaymentMethod(customer.providerCustomerId);
    const { subscription } = await app.subscriptions.subscribe({
      userId: 1,
      plan: 'pro',
      trialDays
    });
    await app.settle();
    return subscription;
  };

  /** A paid payment of a user, and the events of it. */
  const paid = async (email: string | undefined = 'ana@test.com') => {
    const { payment } = await app.payments.createPayment({
      amount: 1999,
      currency: 'EUR',
      userId: 1,
      email,
      description: 'Order 12',
      reference: 'ORD-12'
    });
    await app.gateway.confirmPayment(payment.providerPaymentId!);
    await app.settle();
    return payment;
  };

  beforeEach(async () => {
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
    app = await usePayments({ APP_NAME: 'Shop' });
    received = [];
    stop = onPaymentEvent('*', (entry) => {
      received.push(entry);
    });
    sendEmail = jest.fn();
  });

  afterEach(() => {
    stop();
    jest.restoreAllMocks();
    clearPaymentOverrides();
    delete configOverrides.APP_NAME;
  });

  afterAll(() => {
    resetContext();
  });

  describe('with the templates of the module', () => {
    let engine: HandlebarsTemplateEngine;

    /** Renders the email the last call of the mailer was given. */
    const rendered = async () => {
      const email = sendEmail.mock.calls.at(-1)![0];
      return {
        email,
        subject: await engine.render(`${email.template}.subject`, email.data),
        html: await engine.render(`${email.template}.html`, email.data)
      };
    };

    beforeEach(() => {
      engine = new HandlebarsTemplateEngine();
      define(engine, TemplateEngine);
      define({ sendEmail }, EmailService);
    });

    test('sends the receipt of a paid payment', async () => {
      await paid();

      await expect(sendPaymentEmail(event('payment.succeeded'))).resolves.toBe(
        true
      );

      const { email, subject, html } = await rendered();
      expect(email).toMatchObject({
        to: 'ana@test.com',
        template: 'emails/payment-receipt',
        data: {
          appName: 'Shop',
          amount: '€19.99',
          description: 'Order 12',
          reference: 'ORD-12'
        }
      });
      expect(email.subject).toBeUndefined();
      expect(subject).toBe('Your receipt for €19.99');
      expect(html).toContain('we received your payment of €19.99');
      expect(html).toContain('Order 12');
      expect(html).toContain('ORD-12');
      expect(html).toContain('View receipt');
      expect(html).not.toContain('emails.payments');
    });

    test('sends the receipt with the subscriptions off', async () => {
      app = await usePayments({
        APP_NAME: 'Shop',
        PAYMENTS_SUBSCRIPTIONS_ENABLED: false,
        PAYMENTS_SUCCESS_URL: 'https://shop.test/orders'
      });
      define(engine, TemplateEngine);
      define({ sendEmail }, EmailService);
      await paid();

      await expect(sendPaymentEmail(event('payment.succeeded'))).resolves.toBe(
        true
      );

      expect(sendEmail.mock.calls.at(-1)![0]).toMatchObject({
        to: 'ana@test.com',
        template: 'emails/payment-receipt',
        data: { amount: '€19.99', plan: '', link: 'https://shop.test/orders' }
      });
    });

    test('tells of a failed renewal with its next attempt', async () => {
      const subscription = await subscribed();
      await app.gateway.renewSubscription(
        subscription.providerSubscriptionId!,
        'failed'
      );
      await app.settle();

      await expect(sendPaymentEmail(event('payment.failed'))).resolves.toBe(
        true
      );

      const { email, subject, html } = await rendered();
      expect(email.data).toMatchObject({
        amount: '$10.00',
        plan: 'Pro',
        reason: expect.any(String),
        retry: expect.stringMatching(/\d{4}/)
      });
      expect(subject).toBe('Your payment of $10.00 failed');
      expect(html).toContain('We could not process your payment of $10.00');
      expect(html).toContain('Pro');
    });

    test('confirms a refund with its own amount', async () => {
      const payment = await paid();
      await app.payments.refundPayment(payment.id, { amount: 500 });
      await app.settle();

      await sendPaymentEmail(event('refund.succeeded'));

      const { email, subject, html } = await rendered();
      expect(email.template).toBe('emails/payment-refunded');
      expect(subject).toBe('Your refund of €5.00');
      expect(html).toContain('We refunded €5.00');
    });

    test('asks to confirm a renewal the bank holds, never a payment being made', async () => {
      configOverrides.PAYMENTS_SUCCESS_URL = 'https://shop.test/billing';
      const subscription = await subscribed();
      const customer = app.tables.PaymentCustomer.one()!;
      app.tables.PaymentMethod.rows.push({
        id: 'action',
        provider: 'fake',
        providerPaymentMethodId: FAKE_ACTION_METHOD,
        customerId: customer.id,
        userId: '1',
        type: 'card'
      });
      await app.payments.createPayment({
        amount: 900,
        userId: 1,
        paymentMethodId: 'action'
      });
      await app.settle();
      const making = event('payment.requiresAction');

      await expect(sendPaymentEmail(making)).resolves.toBe(false);
      await expect(
        sendPaymentEmail({
          ...making,
          payment: { ...making.payment!, subscriptionId: subscription.id },
          subscription
        })
      ).resolves.toBe(true);

      const { email, subject, html } = await rendered();
      expect(email.template).toBe('emails/payment-action-required');
      expect(subject).toBe('Confirm your payment of $9.00');
      expect(html).toContain('https://shop.test/billing');
      expect(html).toContain('Confirm payment');
    });

    test('confirms a canceled subscription and announces the end of a trial', async () => {
      const subscription = await subscribed(7);
      await app.gateway.announceTrialEnd(subscription.providerSubscriptionId!);
      await app.settle();
      await app.subscriptions.cancel(subscription.id, false);
      await app.settle();

      await sendPaymentEmail(event('subscription.trialWillEnd'));
      const trial = await rendered();
      await sendPaymentEmail(event('subscription.canceled'));
      const canceled = await rendered();

      expect(trial.email.template).toBe('emails/subscription-trial-ending');
      expect(trial.subject).toBe('Your trial ends soon');
      expect(trial.html).toContain(
        `The trial of your subscription ends on ${trial.email.data.date}`
      );
      expect(trial.email.data.date).toMatch(/\d{4}/);
      expect(canceled.email.template).toBe('emails/subscription-canceled');
      expect(canceled.subject).toBe('Your subscription was canceled');
      expect(canceled.html).toContain('Pro');
    });

    test('sends the email in the locale of the customer', async () => {
      await paid();
      const paidEvent = event('payment.succeeded');

      await sendPaymentEmail({
        ...paidEvent,
        customer: { ...paidEvent.customer!, locale: 'de' }
      });

      expect(sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          locale: 'de',
          data: expect.objectContaining({
            amount: expect.stringMatching(/^19,99\s€$/)
          })
        })
      );
    });
  });

  describe('without a template', () => {
    test('sends the translations as a plain text email', async () => {
      define({ sendEmail }, EmailService);
      await paid();

      await expect(sendPaymentEmail(event('payment.succeeded'))).resolves.toBe(
        true
      );

      const email = sendEmail.mock.calls[0][0];
      expect(email).toMatchObject({
        to: 'ana@test.com',
        subject: 'Your receipt for €19.99'
      });
      expect(email.template).toBeUndefined();
      expect(email.text.split('\n\n')).toEqual([
        expect.any(String),
        'Thank you, we received your payment of €19.99.',
        'Description: Order 12',
        'Reference: ORD-12',
        expect.stringMatching(/^Date: /),
        expect.stringMatching(/^Receipt: http/),
        expect.stringMatching(/^--\n.*Shop/)
      ]);
    });

    test('sets the subject of a template without one', async () => {
      define({ sendEmail }, EmailService);
      define(
        {
          hasTemplate: async (name: string) => name.endsWith('.txt')
        },
        TemplateEngine
      );
      await paid();

      await sendPaymentEmail(event('payment.succeeded'));

      expect(sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          template: 'emails/payment-receipt',
          subject: 'Your receipt for €19.99'
        })
      );
    });
  });

  describe('a payment of a guest', () => {
    test('sends the email to the address the payment was created with', async () => {
      define({ sendEmail }, EmailService);
      const { payment } = await app.payments.createPayment({
        amount: 1999,
        email: 'guest@test.com'
      });
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      await app.settle();

      expect(app.tables.PaymentCustomer.rows).toHaveLength(0);
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'guest@test.com',
          subject: 'Your receipt for $19.99'
        })
      );
    });
  });

  describe('nothing to send', () => {
    test('sends nothing without a mailer or an address', async () => {
      await paid();
      await expect(sendPaymentEmail(event('payment.succeeded'))).resolves.toBe(
        false
      );

      define({ sendEmail }, EmailService);
      const paidEvent = event('payment.succeeded');
      const withoutAddress = { ...paidEvent.payment!, email: null };
      await expect(
        sendPaymentEmail({
          ...paidEvent,
          customer: undefined,
          payment: withoutAddress
        })
      ).resolves.toBe(false);
      await expect(
        sendPaymentEmail({
          ...paidEvent,
          customer: { ...paidEvent.customer!, email: null },
          payment: withoutAddress
        })
      ).resolves.toBe(false);
      expect(sendEmail).not.toHaveBeenCalled();
    });

    test('sends nothing for an event without an email or with it turned off', async () => {
      await paid();
      define({ sendEmail }, EmailService);
      const paidEvent = event('payment.succeeded');

      await expect(
        sendPaymentEmail({ ...paidEvent, type: 'payment.canceled' })
      ).resolves.toBe(false);
      configOverrides.PAYMENTS_EMAILS_RECEIPT = false;
      await expect(sendPaymentEmail(paidEvent)).resolves.toBe(false);
      delete configOverrides.PAYMENTS_EMAILS_RECEIPT;
      configOverrides.PAYMENTS_EMAILS_ENABLED = false;
      await expect(sendPaymentEmail(paidEvent)).resolves.toBe(false);
      expect(sendEmail).not.toHaveBeenCalled();
    });

    test('formats an event without its records', async () => {
      define({ sendEmail }, EmailService);

      await expect(
        sendPaymentEmail({
          id: 'e1',
          type: 'subscription.canceled',
          gateway: 'fake',
          userId: '1',
          createdAt: new Date(),
          customer: {
            id: 'c1',
            provider: 'fake',
            providerCustomerId: 'cus_1',
            userId: '1',
            email: 'ana@test.com',
            name: null,
            locale: null,
            defaultPaymentMethodId: null,
            deletedAtProvider: null,
            createdAt: new Date(),
            updatedAt: new Date()
          }
        })
      ).resolves.toBe(true);

      expect(sendEmail.mock.calls[0][0].text).not.toContain('Plan:');
    });
  });
});
