import {
  configOverrides,
  createLogger,
  ErrorCode,
  PaymentError
} from '@appweaver/common';
import { resetContext } from '@appweaver/testing';
import { onFakePaymentEvent } from '../../gateway/fake-gateway';
import { onPaymentEvent } from '../../service/payment-handlers';
import { PaymentEvent } from '../../types';
import {
  clearPaymentOverrides,
  PaymentsApp,
  usePayments
} from '../fixtures/payments-app';

const logger = createLogger('payments');
const DAY = 86_400_000;

describe('SubscriptionsService', () => {
  let app: PaymentsApp;
  let received: PaymentEvent[];
  let stop: () => void;

  const types = () => received.map((event) => event.type);

  /** A monthly plan read from the gateway, and a user with a saved card. */
  const withPlan = async (card = true) => {
    app.gateway.addPrice({ id: 'price_pro', key: 'pro', name: 'Pro' });
    await app.subscriptions.syncPlans();
    const customer = await app.payments.ensureCustomer({
      userId: 1,
      email: 'ana@test.com'
    });
    if (card) {
      await app.gateway.attachPaymentMethod(customer.providerCustomerId);
    }
    await app.settle();
    received.length = 0;
    return customer;
  };

  beforeEach(async () => {
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
    app = await usePayments();
    received = [];
    stop = onPaymentEvent('*', (event) => {
      received.push(event);
    });
  });

  afterEach(async () => {
    // The events of the fake gateway still on their way would be applied to the records of the next test
    await app.gateway.flush();
    stop();
    jest.restoreAllMocks();
    clearPaymentOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('syncPlans', () => {
    test('reads the prices of the gateways into the plans', async () => {
      app.gateway.addPrice({ id: 'price_pro', key: 'pro', name: 'Pro' });
      app.gateway.addPrice({
        id: 'price_team',
        amount: 5000,
        interval: 'year',
        trialDays: 14
      });

      const plans = await app.subscriptions.syncPlans();

      expect(plans).toMatchObject([
        {
          provider: 'fake',
          key: 'pro',
          name: 'Pro',
          amount: 1000,
          currency: 'USD',
          interval: 'month',
          active: true
        },
        { key: 'price_team', amount: 5000, interval: 'year', trialDays: 14 }
      ]);
      await expect(app.subscriptions.listPlans()).resolves.toHaveLength(2);
      await expect(app.subscriptions.listPlans('other')).resolves.toEqual([]);
    });

    test('updates a changed plan and deactivates the one of a removed price', async () => {
      app.gateway.addPrice({ id: 'price_pro', key: 'pro' });
      app.gateway.addPrice({ id: 'price_old', key: 'old' });
      await app.subscriptions.syncPlans('fake');
      jest
        .spyOn(app.gateway, 'listPrices')
        .mockResolvedValue([
          app.gateway.addPrice({ id: 'price_pro', key: 'pro', amount: 1200 })
        ]);

      const plans = await app.subscriptions.syncPlans('fake');

      expect(plans).toMatchObject([{ key: 'pro', amount: 1200 }]);
      expect(app.tables.PaymentPlan.rows).toHaveLength(2);
      expect(app.tables.PaymentPlan.one({ key: 'old' })).toMatchObject({
        active: false
      });
      await expect(app.subscriptions.listPlans('fake')).resolves.toHaveLength(
        1
      );
      await expect(
        app.subscriptions.getPlan('old', 'fake')
      ).rejects.toMatchObject({
        code: 'PAYMENT_PLAN_UNKNOWN',
        details: { plan: 'old' }
      });
    });

    test('skips a gateway without prices', async () => {
      jest.spyOn(app.gateway, 'supports').mockReturnValue(false);
      const list = jest.spyOn(app.gateway, 'listPrices');

      await expect(app.subscriptions.syncPlans()).resolves.toEqual([]);
      expect(list).not.toHaveBeenCalled();
    });
  });

  describe('subscribe', () => {
    test('charges the saved payment method of the customer', async () => {
      await withPlan();

      const { subscription, nextAction } = await app.subscriptions.subscribe({
        userId: 1,
        plan: 'pro',
        metadata: { source: 'pricing' }
      });
      await app.settle();

      expect(subscription).toMatchObject({
        provider: 'fake',
        status: 'active',
        userId: '1',
        planKey: 'pro',
        quantity: 1,
        providerSubscriptionId: expect.stringMatching(/^sub_fake_/),
        currentPeriodEnd: expect.any(Date)
      });
      expect(nextAction).toEqual({ type: 'none' });
      expect(app.tables.PaymentSubscription.rows).toHaveLength(1);
      const invoices = await app.subscriptions.listInvoices(subscription.id);
      expect(invoices).toMatchObject([
        { status: 'paid', amountDue: 1000, amountPaid: 1000 }
      ]);
      expect(app.tables.Payment.one()).toMatchObject({
        status: 'succeeded',
        amount: 1000,
        subscriptionId: subscription.id
      });
      expect(types()).toEqual(
        expect.arrayContaining([
          'subscription.created',
          'invoice.paid',
          'payment.succeeded'
        ])
      );
      expect(types().filter((type) => type === 'subscription.created')).toEqual(
        ['subscription.created']
      );
      await expect(app.subscriptions.isActive(1)).resolves.toBe(true);
      await expect(app.subscriptions.isActive(1, 'pro')).resolves.toBe(true);
      await expect(app.subscriptions.isActive(1, 'team')).resolves.toBe(false);
      await expect(app.subscriptions.isActive(2)).resolves.toBe(false);
      await expect(
        app.subscriptions.findSubscription(1, 'pro')
      ).resolves.toMatchObject({ id: subscription.id });
      await expect(app.subscriptions.findSubscription(2)).resolves.toBeNull();
    });

    test('waits for the client to confirm the first payment without a saved method', async () => {
      configOverrides.PAYMENTS_GATEWAYS = { fake: { publicKey: 'pk_fake' } };
      await withPlan(false);

      const { subscription, nextAction } = await app.subscriptions.subscribe({
        userId: 1,
        plan: 'pro',
        quantity: 3
      });
      await app.settle();

      expect(subscription).toMatchObject({ status: 'incomplete', quantity: 3 });
      expect(nextAction).toMatchObject({
        type: 'confirm',
        publicKey: 'pk_fake'
      });
      await expect(app.subscriptions.isActive(1)).resolves.toBe(false);
      await expect(app.subscriptions.findSubscription(1)).resolves.toBeNull();

      await app.gateway.confirmPayment(
        (nextAction as { clientSecret: string }).clientSecret.replace(
          /_secret.*$/,
          ''
        )
      );
      await app.settle();

      await expect(
        app.subscriptions.getSubscription(subscription.id)
      ).resolves.toMatchObject({ status: 'active' });
      expect(app.tables.Payment.one()).toMatchObject({
        status: 'succeeded',
        amount: 3000
      });
    });

    test('starts the trial of the plan or of the call', async () => {
      app.gateway.addPrice({ id: 'price_trial', key: 'trial', trialDays: 7 });
      await withPlan(false);

      const ofPlan = await app.subscriptions.subscribe({
        userId: 1,
        plan: 'trial'
      });
      const ofCall = await app.subscriptions.subscribe({
        userId: 1,
        plan: 'pro',
        trialDays: 2
      });
      await app.settle();

      expect(ofPlan.subscription).toMatchObject({
        status: 'trialing',
        trialEnd: expect.any(Date)
      });
      expect(
        ofCall.subscription.trialEnd!.valueOf() -
          ofCall.subscription.currentPeriodStart!.valueOf()
      ).toBe(2 * DAY);

      await app.gateway.announceTrialEnd(
        ofPlan.subscription.providerSubscriptionId!
      );
      await app.settle();

      expect(types()).toContain('subscription.trialWillEnd');
    });

    test('refuses an unknown plan and the payment method of another customer', async () => {
      await withPlan();
      const other = await app.payments.ensureCustomer({ userId: 2 });
      const card = await app.gateway.attachPaymentMethod(
        other.providerCustomerId
      );
      await app.settle();
      const method = app.tables.PaymentMethod.one({
        providerPaymentMethodId: card.id
      })!;

      await expect(
        app.subscriptions.subscribe({ userId: 1, plan: 'none' })
      ).rejects.toMatchObject({ code: 'PAYMENT_PLAN_UNKNOWN' });
      await expect(
        app.subscriptions.subscribe({
          userId: 1,
          plan: 'pro',
          paymentMethodId: method.id
        })
      ).rejects.toMatchObject({ code: 'PAYMENT_METHOD_NOT_FOUND' });
      expect(app.tables.PaymentSubscription.rows).toHaveLength(0);
    });

    test('charges the payment method of the call', async () => {
      const customer = await withPlan(false);
      const card = await app.gateway.attachPaymentMethod(
        customer.providerCustomerId
      );
      await app.settle();
      const create = jest.spyOn(app.gateway, 'createSubscription');

      const { subscription } = await app.subscriptions.subscribe({
        userId: 1,
        plan: 'pro',
        paymentMethodId: app.tables.PaymentMethod.one()!.id
      });

      expect(subscription.status).toBe('active');
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentMethodId: card.id,
          idempotencyKey: `subscription-${subscription.id}`
        })
      );
    });

    test('ends the record of a subscription the gateway refused', async () => {
      await withPlan();
      jest.spyOn(app.gateway, 'createSubscription').mockRejectedValue(
        new PaymentError(ErrorCode.PaymentRequestInvalid, 'No such price', {
          gateway: 'fake'
        })
      );

      await expect(
        app.subscriptions.subscribe({ userId: 1, plan: 'pro' })
      ).rejects.toThrow('No such price');

      expect(app.tables.PaymentSubscription.one()).toMatchObject({
        status: 'canceled',
        endedAt: expect.any(Date)
      });
    });

    test.each([
      new Error('timeout'),
      new PaymentError(ErrorCode.PaymentGatewayUnavailable, 'timeout', {
        gateway: 'fake'
      })
    ])(
      'activates a subscription the gateway started without its answer arriving (%s)',
      async (error) => {
        await withPlan();
        const create = app.gateway.createSubscription.bind(app.gateway);
        jest
          .spyOn(app.gateway, 'createSubscription')
          .mockImplementationOnce(async (input) => {
            await create(input);
            throw error;
          });

        await expect(
          app.subscriptions.subscribe({ userId: 1, plan: 'pro' })
        ).rejects.toThrow('timeout');
        await app.settle();

        await expect(app.subscriptions.isActive(1, 'pro')).resolves.toBe(true);
        expect(app.tables.PaymentSubscription.rows).toHaveLength(1);
        expect(types()).toContain('subscription.created');
      }
    );

    describe('with an idempotency key', () => {
      const input = { userId: 1, plan: 'pro', idempotencyKey: 'form-1' };
      const lost = new PaymentError(
        ErrorCode.PaymentGatewayUnavailable,
        'timeout',
        { gateway: 'fake' }
      );

      test('returns the subscription of the first call', async () => {
        await withPlan();
        const create = jest.spyOn(app.gateway, 'createSubscription');

        const first = await app.subscriptions.subscribe(input);
        const second = await app.subscriptions.subscribe(input);

        expect(second.subscription.id).toBe(first.subscription.id);
        expect(second.subscription.status).toBe('active');
        expect(create).toHaveBeenCalledTimes(1);
      });

      test('sends a subscription without an answer again, never starting two', async () => {
        await withPlan();
        const create = app.gateway.createSubscription.bind(app.gateway);
        const call = jest
          .spyOn(app.gateway, 'createSubscription')
          .mockImplementationOnce(async (sent) => {
            await create(sent);
            throw lost;
          });

        await expect(app.subscriptions.subscribe(input)).rejects.toThrow(
          'timeout'
        );
        const { subscription } = await app.subscriptions.subscribe(input);
        await app.settle();

        expect(subscription.status).toBe('active');
        expect(app.tables.PaymentSubscription.rows).toHaveLength(1);
        expect(call.mock.calls.map(([sent]) => sent.idempotencyKey)).toEqual([
          `subscription-${subscription.id}`,
          `subscription-${subscription.id}`
        ]);
        await expect(call.mock.results[1].value).resolves.toMatchObject({
          id: subscription.providerSubscriptionId
        });
      });

      test('keeps the subscription open when sending it again is refused', async () => {
        await withPlan();
        jest
          .spyOn(app.gateway, 'createSubscription')
          .mockRejectedValueOnce(lost)
          .mockRejectedValueOnce(
            new PaymentError(ErrorCode.PaymentRequestInvalid, 'Key in use', {
              gateway: 'fake'
            })
          );

        await expect(app.subscriptions.subscribe(input)).rejects.toThrow();
        await expect(app.subscriptions.subscribe(input)).rejects.toThrow(
          'Key in use'
        );

        expect(app.tables.PaymentSubscription.one()!.status).toBe('incomplete');
      });

      test('refuses to send it again once the gateway may have forgotten the key', async () => {
        await withPlan();
        const call = jest
          .spyOn(app.gateway, 'createSubscription')
          .mockRejectedValueOnce(lost);
        await expect(app.subscriptions.subscribe(input)).rejects.toThrow();
        app.tables.PaymentSubscription.rows[0].createdAt = new Date(
          Date.now() - DAY
        );

        await expect(app.subscriptions.subscribe(input)).rejects.toMatchObject({
          code: 'PAYMENT_INVALID_STATE',
          details: { action: 'retry' }
        });
        expect(call).toHaveBeenCalledTimes(1);
      });

      test('creates one subscription for two calls at once', async () => {
        await withPlan();

        const results = await Promise.all([
          app.subscriptions.subscribe(input),
          app.subscriptions.subscribe(input)
        ]);

        expect(results[0].subscription.id).toBe(results[1].subscription.id);
        expect(app.tables.PaymentSubscription.rows).toHaveLength(1);
      });

      test('refuses the key of another call', async () => {
        await withPlan();
        await app.subscriptions.subscribe(input);

        for (const other of [
          { ...input, userId: 2 },
          { ...input, plan: 'basic' },
          { ...input, quantity: 2 }
        ]) {
          await expect(
            app.subscriptions.subscribe(other)
          ).rejects.toMatchObject({
            code: 'PAYMENT_REQUEST_INVALID',
            details: { param: 'idempotencyKey' }
          });
        }
        await expect(
          app.subscriptions.createCheckout(input)
        ).rejects.toMatchObject({ code: 'PAYMENT_REQUEST_INVALID' });
      });
    });

    test('refuses a gateway without subscriptions', async () => {
      await withPlan();
      jest.spyOn(app.gateway, 'supports').mockReturnValue(false);

      await expect(
        app.subscriptions.subscribe({ userId: 1, plan: 'pro' })
      ).rejects.toMatchObject({
        code: 'PAYMENT_CAPABILITY_UNSUPPORTED',
        details: { capability: 'subscriptions' }
      });
    });
  });

  describe('createCheckout', () => {
    test('starts the subscription on the page of the gateway', async () => {
      configOverrides.PAYMENTS_SUCCESS_URL = 'https://app.test/done';
      await withPlan(false);

      const { subscription, nextAction } =
        await app.subscriptions.createCheckout({
          userId: 1,
          plan: 'pro',
          locale: 'hr'
        });

      expect(subscription.status).toBe('incomplete');
      expect(nextAction).toEqual({
        type: 'redirect',
        url: expect.any(String)
      });
      const checkoutId = /cs_fake_\w+/.exec(
        (nextAction as { url: string }).url
      )![0];
      expect(app.gateway.checkoutInput(checkoutId)).toMatchObject({
        mode: 'subscription',
        priceId: 'price_pro',
        successUrl: 'https://app.test/done',
        cancelUrl: 'https://app.test/done',
        locale: 'hr'
      });

      await app.gateway.completeCheckout(checkoutId);
      await app.settle();

      expect(app.tables.PaymentSubscription.rows).toHaveLength(1);
      await expect(
        app.subscriptions.getSubscription(subscription.id)
      ).resolves.toMatchObject({
        status: 'active',
        providerSubscriptionId: expect.any(String)
      });
      expect(types()).toEqual(
        expect.arrayContaining(['subscription.created', 'invoice.paid'])
      );
    });

    test('uses the URLs of the call', async () => {
      await withPlan(false);
      const create = jest.spyOn(app.gateway, 'createCheckout');

      await app.subscriptions.createCheckout({
        userId: 1,
        plan: 'pro',
        successUrl: 'https://app.test/ok',
        cancelUrl: 'https://app.test/back'
      });

      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          successUrl: 'https://app.test/ok',
          cancelUrl: 'https://app.test/back'
        })
      );
    });

    test('returns the same page for the same idempotency key', async () => {
      await withPlan(false);
      const input = { userId: 1, plan: 'pro', idempotencyKey: 'page-1' };
      const create = app.gateway.createCheckout.bind(app.gateway);
      jest
        .spyOn(app.gateway, 'createCheckout')
        .mockImplementationOnce(async (sent) => {
          await create(sent);
          throw new PaymentError(
            ErrorCode.PaymentGatewayUnavailable,
            'timeout',
            { gateway: 'fake' }
          );
        });

      await expect(app.subscriptions.createCheckout(input)).rejects.toThrow(
        'timeout'
      );
      const first = await app.subscriptions.createCheckout(input);
      const second = await app.subscriptions.createCheckout(input);

      expect(second).toEqual(first);
      expect(app.tables.PaymentSubscription.rows).toHaveLength(1);

      const { url } = first.nextAction as { url: string };
      await app.gateway.completeCheckout(/cs_fake_\w+/.exec(url)![0]);
      await app.settle();

      await expect(
        app.subscriptions.createCheckout(input)
      ).resolves.toMatchObject({
        subscription: { id: first.subscription.id, status: 'active' }
      });
    });

    test('ends the record when the page cannot be created', async () => {
      await withPlan(false);
      jest
        .spyOn(app.gateway, 'createCheckout')
        .mockRejectedValueOnce(new Error('down'))
        .mockResolvedValueOnce({
          id: 'cs_1',
          status: 'open'
        });

      await expect(
        app.subscriptions.createCheckout({ userId: 1, plan: 'pro' })
      ).rejects.toThrow('down');
      expect(app.tables.PaymentSubscription.one()).toMatchObject({
        status: 'canceled'
      });
      await expect(
        app.subscriptions.createCheckout({ userId: 1, plan: 'pro' })
      ).resolves.toMatchObject({ nextAction: { type: 'none' } });
    });
  });

  describe('cancel', () => {
    const subscribed = async () => {
      await withPlan();
      const { subscription } = await app.subscriptions.subscribe({
        userId: 1,
        plan: 'pro'
      });
      await app.settle();
      received.length = 0;
      return subscription;
    };

    test('keeps the subscription until the end of its period, and resumes it', async () => {
      const subscription = await subscribed();

      const canceling = await app.subscriptions.cancel(subscription.id);
      expect(canceling).toMatchObject({
        status: 'active',
        cancelAtPeriodEnd: true
      });
      await expect(app.subscriptions.isActive(1)).resolves.toBe(true);

      const resumed = await app.subscriptions.resume(subscription.id);
      expect(resumed.cancelAtPeriodEnd).toBe(false);

      await app.subscriptions.cancel(subscription.id);
      await app.gateway.renewSubscription(subscription.providerSubscriptionId!);
      await app.settle();

      await expect(
        app.subscriptions.getSubscription(subscription.id)
      ).resolves.toMatchObject({
        status: 'canceled',
        endedAt: expect.any(Date)
      });
      expect(
        types().filter((type) => type === 'subscription.canceled')
      ).toEqual(['subscription.canceled']);
    });

    test('ends the subscription at once', async () => {
      const subscription = await subscribed();

      const canceled = await app.subscriptions.cancel(subscription.id, false);
      await app.settle();

      expect(canceled).toMatchObject({
        status: 'canceled',
        canceledAt: expect.any(Date)
      });
      expect(types()).toEqual(['subscription.canceled']);
      expect(received[0]).toMatchObject({
        subscription: { id: subscription.id },
        customer: { email: 'ana@test.com' }
      });
      await expect(app.subscriptions.isActive(1)).resolves.toBe(false);
      await expect(
        app.subscriptions.cancel(subscription.id)
      ).rejects.toMatchObject({
        code: 'PAYMENT_INVALID_STATE',
        details: { status: 'canceled', action: 'cancel' }
      });
      await expect(
        app.subscriptions.resume(subscription.id)
      ).rejects.toMatchObject({ code: 'PAYMENT_INVALID_STATE' });
      await expect(app.subscriptions.cancel('none')).rejects.toMatchObject({
        code: 'PAYMENT_SUBSCRIPTION_NOT_FOUND'
      });
    });

    test('changes the plan of a subscription', async () => {
      const subscription = await subscribed();
      app.gateway.addPrice({ id: 'price_team', key: 'team', amount: 4000 });
      await app.subscriptions.syncPlans();
      const update = jest.spyOn(app.gateway, 'updateSubscription');

      const changed = await app.subscriptions.changePlan(
        subscription.id,
        'team',
        { quantity: 2, prorate: false }
      );
      await app.subscriptions.changePlan(subscription.id, 'pro');

      expect(changed).toMatchObject({
        planKey: 'team',
        providerPriceId: 'price_team',
        quantity: 2
      });
      expect(update).toHaveBeenNthCalledWith(
        1,
        subscription.providerSubscriptionId,
        { priceId: 'price_team', quantity: 2, prorate: false }
      );
      expect(update).toHaveBeenNthCalledWith(
        2,
        subscription.providerSubscriptionId,
        { priceId: 'price_pro', quantity: undefined, prorate: true }
      );
      await expect(
        app.subscriptions.changePlan(subscription.id, 'none')
      ).rejects.toMatchObject({ code: 'PAYMENT_PLAN_UNKNOWN' });
    });

    test('moves a subscription whose renewal failed, within its grace period', async () => {
      const subscription = await subscribed();

      await app.gateway.renewSubscription(
        subscription.providerSubscriptionId!,
        'failed'
      );
      await app.settle();

      const pastDue = await app.subscriptions.getSubscription(subscription.id);
      expect(pastDue).toMatchObject({
        status: 'pastDue',
        pastDueAt: expect.any(Date)
      });
      expect(types()).toEqual(
        expect.arrayContaining([
          'subscription.pastDue',
          'invoice.paymentFailed',
          'payment.failed'
        ])
      );
      await expect(app.subscriptions.isActive(1)).resolves.toBe(true);
      await expect(
        app.subscriptions.isActive(
          1,
          undefined,
          new Date(pastDue.pastDueAt!.valueOf() + 4 * DAY)
        )
      ).resolves.toBe(false);

      await app.gateway.renewSubscription(subscription.providerSubscriptionId!);
      await app.settle();

      await expect(
        app.subscriptions.getSubscription(subscription.id)
      ).resolves.toMatchObject({ status: 'active', pastDueAt: null });
      await expect(
        app.subscriptions.listInvoices(subscription.id)
      ).resolves.toHaveLength(3);
    });
  });

  describe('createPortalSession', () => {
    test('returns the URL of the page of the gateway', async () => {
      configOverrides.PAYMENTS_SUCCESS_URL = 'https://app.test/done';

      await expect(
        app.subscriptions.createPortalSession({ userId: 1 })
      ).resolves.toBe('https://app.test/done');
      await expect(
        app.subscriptions.createPortalSession(
          { userId: 1 },
          'https://app.test/account'
        )
      ).resolves.toBe('https://app.test/account');
    });
  });

  describe('reconcile', () => {
    test('reads the stale subscriptions again and gives up the ones never created', async () => {
      await withPlan();
      const { subscription: renewed } = await app.subscriptions.subscribe({
        userId: 1,
        plan: 'pro'
      });
      const { subscription: current } = await app.subscriptions.subscribe({
        userId: 1,
        plan: 'pro'
      });
      const { subscription: abandoned } =
        await app.subscriptions.createCheckout({ userId: 1, plan: 'pro' });
      await app.settle();
      onFakePaymentEvent(undefined);
      await app.gateway.cancelSubscription(renewed.providerSubscriptionId!);
      const now = new Date(Date.now() + 40 * DAY);
      for (const row of app.tables.PaymentSubscription.rows) {
        row.updatedAt = new Date(now.valueOf() - DAY);
      }
      app.tables.PaymentSubscription.rows.find(
        (row) => row.id === current.id
      )!.currentPeriodEnd = new Date(now.valueOf() + DAY);

      const handled = await app.subscriptions.reconcile(now, 10);

      expect(handled).toBe(2);
      expect(
        app.tables.PaymentSubscription.one({ id: renewed.id })
      ).toMatchObject({ status: 'canceled' });
      expect(
        app.tables.PaymentSubscription.one({ id: abandoned.id })
      ).toMatchObject({ status: 'canceled' });
      expect(
        app.tables.PaymentSubscription.one({ id: current.id })
      ).toMatchObject({ status: 'active' });
    });

    test('touches an unchanged subscription and goes on after a failed read', async () => {
      await withPlan(false);
      const { subscription: open } = await app.subscriptions.subscribe({
        userId: 1,
        plan: 'pro'
      });
      const { subscription: broken } = await app.subscriptions.subscribe({
        userId: 1,
        plan: 'pro'
      });
      await app.settle();
      for (const row of app.tables.PaymentSubscription.rows) {
        row.updatedAt = new Date(0);
      }
      const read = app.gateway.getSubscription.bind(app.gateway);
      jest
        .spyOn(app.gateway, 'getSubscription')
        .mockImplementation((id) =>
          id === broken.providerSubscriptionId
            ? Promise.reject(new Error('timeout'))
            : read(id)
        );
      const now = new Date();

      await expect(app.subscriptions.reconcile(now, 10)).resolves.toBe(1);

      expect(
        app.tables.PaymentSubscription.one({ id: open.id })!.updatedAt
      ).toEqual(now);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ subscription: broken.id }),
        'Subscription not reconciled'
      );
    });
  });

  describe('sync', () => {
    test('returns a subscription the gateway never created as it is', async () => {
      await withPlan(false);
      const { subscription } = await app.subscriptions.createCheckout({
        userId: 1,
        plan: 'pro'
      });

      await expect(app.subscriptions.sync(subscription.id)).resolves.toEqual({
        subscription: expect.objectContaining({ status: 'incomplete' }),
        nextAction: { type: 'none' }
      });
    });
  });

  describe('with the subscriptions off', () => {
    beforeEach(async () => {
      app = await usePayments({ PAYMENTS_SUBSCRIPTIONS_ENABLED: false });
    });

    test('fails every call reading or writing a plan, a subscription or an invoice', async () => {
      const { subscriptions } = app;
      const calls: (() => Promise<unknown>)[] = [
        () => subscriptions.syncPlans(),
        () => subscriptions.listPlans(),
        () => subscriptions.getPlan('pro', 'fake'),
        () => subscriptions.subscribe({ userId: 1, plan: 'pro' }),
        () => subscriptions.createCheckout({ userId: 1, plan: 'pro' }),
        () => subscriptions.getSubscription('s1'),
        () => subscriptions.findSubscription(1),
        () => subscriptions.isActive(1),
        () => subscriptions.cancel('s1'),
        () => subscriptions.resume('s1'),
        () => subscriptions.changePlan('s1', 'pro'),
        () => subscriptions.sync('s1'),
        () => subscriptions.listInvoices('s1'),
        () => subscriptions.reconcile(new Date(), 10)
      ];

      for (const call of calls) {
        await expect(call()).rejects.toMatchObject({
          code: 'PAYMENT_SUBSCRIPTIONS_DISABLED',
          message: expect.stringContaining('payments.subscriptions.enabled')
        });
      }
      // Nothing was created at the gateway before failing
      expect(app.tables.PaymentCustomer.all()).toEqual([]);
    });

    test('still opens the billing page of the gateway', async () => {
      await expect(
        app.subscriptions.createPortalSession(
          { userId: 1 },
          'https://app.test/account'
        )
      ).resolves.toBe('https://app.test/account');
    });
  });
});
