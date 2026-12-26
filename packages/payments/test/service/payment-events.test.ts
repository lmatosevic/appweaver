import { configOverrides, createLogger } from '@appweaver/common';
import { define, EmailService } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import { onFakePaymentEvent } from '../../gateway/fake-gateway';
import { onPaymentEvent } from '../../service/payment-handlers';
import { GatewayEvent, PaymentEvent } from '../../types';
import {
  clearPaymentOverrides,
  PaymentsApp,
  usePayments
} from '../fixtures/payments-app';

const logger = createLogger('payments');
const DAY = 86_400_000;

describe('PaymentEvents', () => {
  let app: PaymentsApp;
  let received: PaymentEvent[];
  let stop: () => void;

  const types = () => received.map((event) => event.type);

  /** Sends an event of the fake gateway as its webhook request. */
  const send = (event: GatewayEvent) => {
    const { body, headers } = app.gateway.signWebhook(event);
    return app.events.receiveWebhook('fake', body, headers);
  };

  /** The last event of a type the fake gateway emitted. */
  const emitted = (type: string) =>
    app.gateway.events.filter((event) => event.type === type).at(-1)!;

  /** A payment waiting for its webhooks: the fake gateway keeps its events until the test sends them. */
  const unpaid = async (amount = 1000) => {
    onFakePaymentEvent(undefined);
    const { payment } = await app.payments.createPayment({
      amount,
      userId: 1,
      email: 'ana@test.com'
    });
    return payment;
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

  afterEach(() => {
    jest.useRealTimers();
    stop();
    jest.restoreAllMocks();
    clearPaymentOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('receiveWebhook', () => {
    test('stores a verified event, then applies it in a job', async () => {
      const payment = await unpaid();
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      const event = emitted('payment.succeeded');

      const record = await send(event);

      expect(record).toMatchObject({
        provider: 'fake',
        providerEventId: event.id,
        type: 'payment.succeeded',
        kind: 'payment',
        status: 'received'
      });
      expect(app.queue.jobs).toEqual([
        {
          queue: 'payments',
          data: { kind: 'webhook', id: record!.id },
          options: expect.objectContaining({ attempts: 5 })
        }
      ]);
      expect(app.tables.Payment.one()).toMatchObject({ status: 'pending' });

      await expect(app.queue.run()).resolves.toEqual([]);

      expect(app.tables.Payment.one()).toMatchObject({ status: 'succeeded' });
      expect(app.tables.PaymentWebhookEvent.one()).toMatchObject({
        status: 'processed',
        attempts: 1,
        processedAt: expect.any(Date)
      });
      expect(types()).toEqual(['payment.succeeded']);
    });

    test('processes an event received twice once', async () => {
      const payment = await unpaid();
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      const event = emitted('payment.succeeded');

      await send(event);
      await expect(send(event)).resolves.toBeNull();
      // Still waiting for its job, so the second delivery queues it again
      expect(app.queue.jobs).toHaveLength(2);
      await app.queue.run();
      await expect(send(event)).resolves.toBeNull();

      expect(app.queue.jobs).toHaveLength(0);
      expect(app.tables.PaymentWebhookEvent.rows).toHaveLength(1);
      expect(app.tables.PaymentTransaction.rows).toHaveLength(1);
      expect(types()).toEqual(['payment.succeeded']);
    });

    test('refuses a wrong or an old signature and an unknown gateway', async () => {
      const payment = await unpaid();
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      const event = emitted('payment.succeeded');
      const { body, headers } = app.gateway.signWebhook(event);
      const old = app.gateway.signWebhook(event, Date.now() - DAY);

      await expect(
        app.events.receiveWebhook('fake', Buffer.from('{}'), headers)
      ).rejects.toMatchObject({ code: 'PAYMENT_WEBHOOK_INVALID' });
      await expect(
        app.events.receiveWebhook('fake', body, {})
      ).rejects.toMatchObject({ code: 'PAYMENT_WEBHOOK_INVALID' });
      await expect(
        app.events.receiveWebhook('fake', old.body, old.headers)
      ).rejects.toMatchObject({ code: 'PAYMENT_WEBHOOK_INVALID' });
      await expect(
        app.events.receiveWebhook('missing', body, headers)
      ).rejects.toMatchObject({ code: 'PAYMENT_GATEWAY_UNKNOWN' });
      expect(app.tables.PaymentWebhookEvent.rows).toHaveLength(0);
    });

    test('stores an event of no use without processing it', async () => {
      const record = await send({
        id: 'evt_ignored',
        type: 'balance.available',
        occurredAt: new Date(),
        livemode: false,
        data: { kind: 'ignored' }
      });

      expect(record).toMatchObject({ status: 'ignored', payload: null });
      expect(app.queue.jobs).toHaveLength(0);
      await expect(
        app.events.processWebhook(record!.id)
      ).resolves.toMatchObject({ status: 'ignored' });
    });

    test('throws the error of the database', async () => {
      app.tables.PaymentWebhookEvent.failures.create = new Error('down');

      await expect(
        send({
          id: 'evt_1',
          type: 'x',
          occurredAt: new Date(),
          livemode: false,
          data: { kind: 'ignored' }
        })
      ).rejects.toThrow();
    });
  });

  describe('processWebhook', () => {
    test('returns nothing for an unknown event', async () => {
      await expect(app.events.processWebhook('none')).resolves.toBeNull();
    });

    test('keeps the event for another attempt, then marks it as failed', async () => {
      configOverrides.PAYMENTS_WEBHOOKS_MAX_ATTEMPTS = 2;
      const payment = await unpaid();
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      const record = (await send(emitted('payment.succeeded')))!;
      jest
        .spyOn(app.gateway, 'getPayment')
        .mockRejectedValue(new Error('gateway down'));

      await expect(app.events.processWebhook(record.id)).rejects.toThrow(
        'gateway down'
      );
      expect(app.tables.PaymentWebhookEvent.one()).toMatchObject({
        status: 'received',
        attempts: 1,
        lastError: 'gateway down'
      });

      await expect(app.events.processWebhook(record.id)).rejects.toThrow();
      expect(app.tables.PaymentWebhookEvent.one()).toMatchObject({
        status: 'failed',
        attempts: 2
      });
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ gateway: 'fake' }),
        expect.stringContaining('Webhook event failed')
      );
      await expect(app.events.processWebhook(record.id)).resolves.toMatchObject(
        { status: 'failed' }
      );
    });

    test('holds an event while it is processed, so a second worker leaves it', async () => {
      const payment = await unpaid();
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      const record = (await send(emitted('payment.succeeded')))!;
      app.queue.jobs.length = 0;
      const actual = app.gateway.getPayment.bind(app.gateway);
      let proceed: () => void = () => undefined;
      const getPayment = jest
        .spyOn(app.gateway, 'getPayment')
        .mockImplementation(async (id) => {
          await new Promise<void>((resolve) => (proceed = resolve));
          return actual(id);
        });
      const [event] = app.tables.PaymentWebhookEvent.rows;
      jest.useFakeTimers();

      const first = app.events.processWebhook(record.id);
      await jest.advanceTimersByTimeAsync(0);
      const taken = event.leasedUntil.getTime();
      expect(taken).toBe(Date.now() + 60_000);
      await expect(app.events.processWebhook(record.id)).resolves.toMatchObject(
        { status: 'received' }
      );
      expect(getPayment).toHaveBeenCalledTimes(1);
      // Old enough to be queued again, were it not held
      event.createdAt = new Date(Date.now() - 120_000);
      await expect(app.events.requeue(new Date(), 10)).resolves.toBe(0);

      // Renewed while it is processed
      await jest.advanceTimersByTimeAsync(20_000);
      expect(event.leasedUntil.getTime()).toBe(taken + 20_000);

      proceed();
      await first;
      jest.useRealTimers();
      expect(event).toMatchObject({ status: 'processed', leasedUntil: null });
      expect(app.tables.Payment.one()).toMatchObject({ status: 'succeeded' });
    });

    test('applies nothing of an event whose processing fails', async () => {
      const payment = await unpaid();
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      const record = (await send(emitted('payment.succeeded')))!;
      // The payment is applied, then marking the event fails: all of it is rolled back
      app.tables.PaymentWebhookEvent.failures.update = new Error('deadlock');

      await expect(app.events.processWebhook(record.id)).rejects.toThrow();

      expect(app.tables.Payment.one()).toMatchObject({ status: 'pending' });
      expect(app.tables.PaymentEvent.rows).toHaveLength(0);
      expect(app.tables.PaymentTransaction.rows).toHaveLength(0);

      await app.events.processWebhook(record.id);
      expect(app.tables.Payment.one()).toMatchObject({ status: 'succeeded' });
    });

    test('applies the object of the event when it is not read again', async () => {
      configOverrides.PAYMENTS_WEBHOOKS_REFETCH = false;
      onFakePaymentEvent(undefined);
      app.gateway.addPrice({ id: 'price_pro', key: 'pro', trialDays: 7 });
      await app.subscriptions.syncPlans();
      const customer = await app.payments.ensureCustomer({ userId: 1 });
      const read = jest.spyOn(app.gateway, 'getSubscription');
      const card = await app.gateway.attachPaymentMethod(
        customer.providerCustomerId
      );
      const { subscription } = await app.subscriptions.subscribe({
        userId: 1,
        plan: 'pro'
      });
      await app.gateway.renewSubscription(subscription.providerSubscriptionId!);
      await app.gateway.detachPaymentMethod(card.id);

      for (const event of app.gateway.events) {
        await send(event);
      }
      await expect(app.queue.run()).resolves.toEqual([]);

      expect(read).not.toHaveBeenCalled();
      expect(app.tables.PaymentSubscription.one()).toMatchObject({
        status: 'active',
        currentPeriodEnd: expect.any(Date)
      });
      expect(app.tables.PaymentInvoice.one()).toMatchObject({
        status: 'paid',
        periodEnd: expect.any(Date)
      });
      expect(app.tables.Payment.one()).toMatchObject({ status: 'succeeded' });
      expect(app.tables.PaymentMethod.rows).toHaveLength(0);
      expect(types()).toEqual(
        expect.arrayContaining([
          'paymentMethod.attached',
          'invoice.paid',
          'payment.succeeded',
          'paymentMethod.detached'
        ])
      );
    });

    test('applies a checkout as it is with its event', async () => {
      configOverrides.PAYMENTS_WEBHOOKS_REFETCH = false;
      const paid = await app.payments.createCheckout({ amount: 500 });
      const expired = await app.payments.createCheckout({ amount: 700 });
      onFakePaymentEvent(undefined);
      await app.gateway.completeCheckout(paid.payment.providerCheckoutId!);
      await app.gateway.completeCheckout(
        expired.payment.providerCheckoutId!,
        'expired'
      );

      await send(emitted('checkout.complete'));
      await send(emitted('checkout.expired'));
      await send({
        ...emitted('checkout.expired'),
        id: 'evt_open',
        data: {
          kind: 'checkout',
          checkout: { id: 'cs_open', status: 'open' }
        }
      });
      await expect(app.queue.run()).resolves.toEqual([]);

      expect(
        app.tables.Payment.all().map((row) => [row.amount, row.status])
      ).toEqual([
        [500, 'succeeded'],
        [700, 'canceled']
      ]);
    });

    test('links the invoice and the payment arriving before their subscription to it', async () => {
      app.gateway.addPrice({ id: 'price_pro', key: 'pro' });
      await app.subscriptions.syncPlans();
      const { subscription, nextAction } =
        await app.subscriptions.createCheckout({ userId: 1, plan: 'pro' });
      onFakePaymentEvent(undefined);
      await app.gateway.completeCheckout(
        (nextAction as { url: string }).url.split('/').pop()!
      );

      // The gateway delivers the events in any order: the checkout and the subscription last
      for (const type of ['invoice.paid', 'payment.succeeded']) {
        await send(emitted(type));
        await app.queue.run();
      }

      const local = await app.subscriptions.getSubscription(subscription.id);
      expect(local).toMatchObject({ status: 'active' });
      expect(app.tables.PaymentInvoice.rows).toEqual([
        expect.objectContaining({ subscriptionId: local.id, status: 'paid' })
      ]);
      expect(app.tables.Payment.rows).toEqual([
        expect.objectContaining({ subscriptionId: local.id })
      ]);
      expect(types()).toEqual([
        'subscription.created',
        'invoice.paid',
        'payment.succeeded'
      ]);
    });

    test('opens and closes the dispute of a payment', async () => {
      const payment = await unpaid();
      onFakePaymentEvent((gateway, event) =>
        app.events.receive(gateway, event)
      );
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      await app.gateway.disputePayment(payment.providerPaymentId!);
      await app.settle();

      expect(app.tables.Payment.one()).toMatchObject({ disputed: true });
      expect(
        app.tables.PaymentTransaction.one({ type: 'dispute' })
      ).toMatchObject({
        status: 'pending',
        amount: 1000,
        reason: 'fraudulent'
      });

      await app.gateway.disputePayment(payment.providerPaymentId!, 'won');
      await app.settle();

      expect(app.tables.Payment.one()).toMatchObject({ disputed: false });
      expect(types()).toEqual([
        'payment.succeeded',
        'dispute.opened',
        'dispute.closed'
      ]);
      expect(received[2].transaction).toMatchObject({ status: 'won' });
    });
  });

  describe('replayWebhook', () => {
    test('processes a failed event again', async () => {
      configOverrides.PAYMENTS_WEBHOOKS_MAX_ATTEMPTS = 1;
      const payment = await unpaid();
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      const record = (await send(emitted('payment.succeeded')))!;
      jest
        .spyOn(app.gateway, 'getPayment')
        .mockRejectedValueOnce(new Error('gateway down'));
      await expect(app.queue.run()).resolves.toHaveLength(1);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ job: { kind: 'webhook', id: record.id } }),
        'Processing of a payment job failed'
      );

      const replayed = await app.events.replayWebhook(record.id);

      expect(replayed).toMatchObject({ status: 'processed', attempts: 1 });
      expect(app.tables.Payment.one()).toMatchObject({ status: 'succeeded' });
    });

    test('throws for an unknown event or one without a payload', async () => {
      const ignored = await send({
        id: 'evt_ignored',
        type: 'x',
        occurredAt: new Date(),
        livemode: false,
        data: { kind: 'ignored' }
      });

      await expect(app.events.replayWebhook('none')).rejects.toMatchObject({
        code: 'PAYMENT_NOT_FOUND'
      });
      await expect(app.events.replayWebhook(ignored!.id)).rejects.toMatchObject(
        { code: 'PAYMENT_NOT_FOUND' }
      );
    });
  });

  describe('dispatch', () => {
    test('leaves an event that cannot be queued to the maintenance', async () => {
      const payment = await unpaid();
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      const record = (await send(emitted('payment.succeeded')))!;
      app.queue.jobs.length = 0;
      app.queue.sendError = new Error('queue down');

      await app.events.processWebhook(record.id);

      expect(app.queue.jobs).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'payment.succeeded' }),
        expect.stringContaining('not queued')
      );
      expect(app.tables.PaymentEvent.one()).toMatchObject({
        status: 'pending'
      });

      const later = new Date(Date.now() + 120_000);
      await expect(app.events.requeue(later, 10)).resolves.toBe(1);
      await app.queue.run();
      expect(types()).toEqual(['payment.succeeded']);
    });
  });

  describe('deliver', () => {
    const paid = async () => {
      const payment = await unpaid();
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      const record = (await send(emitted('payment.succeeded')))!;
      await app.events.processWebhook(record.id);
      app.queue.jobs.length = 0;
      return app.tables.PaymentEvent.one()!.id as string;
    };

    test('delivers an event to its handlers once', async () => {
      const id = await paid();

      await expect(app.events.deliver(id)).resolves.toBe(true);
      await expect(app.events.deliver(id)).resolves.toBe(false);
      await expect(app.events.deliver('none')).resolves.toBe(false);

      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        id,
        type: 'payment.succeeded',
        gateway: 'fake',
        userId: '1',
        payment: { status: 'succeeded' },
        customer: { email: 'ana@test.com' }
      });
      expect(app.tables.PaymentEvent.one()).toMatchObject({
        status: 'delivered',
        attempts: 1,
        deliveredAt: expect.any(Date)
      });
    });

    test('holds an event while its handlers run, so a second worker leaves it', async () => {
      const id = await paid();
      let finish: () => void = () => undefined;
      const slow = jest.fn(
        () => new Promise<void>((resolve) => (finish = resolve))
      );
      const stopSlow = onPaymentEvent('payment.succeeded', slow);
      const [event] = app.tables.PaymentEvent.rows;
      jest.useFakeTimers();

      const first = app.events.deliver(id);
      await jest.advanceTimersByTimeAsync(0);
      const taken = event.leasedUntil.getTime();
      expect(taken).toBe(Date.now() + 60_000);
      await expect(app.events.deliver(id)).resolves.toBe(false);
      expect(slow).toHaveBeenCalledTimes(1);
      // Old enough to be queued again, were it not held
      event.createdAt = new Date(Date.now() - 120_000);
      await expect(app.events.requeue(new Date(), 10)).resolves.toBe(0);

      // Renewed while the handlers run
      await jest.advanceTimersByTimeAsync(20_000);
      expect(event.leasedUntil.getTime()).toBe(taken + 20_000);

      finish();
      await expect(first).resolves.toBe(true);
      jest.useRealTimers();
      stopSlow();
      expect(event).toMatchObject({ status: 'delivered', leasedUntil: null });

      // The lease of a worker that stopped runs out
      event.status = 'pending';
      event.leasedUntil = new Date(Date.now() - 1000);
      await expect(app.events.deliver(id)).resolves.toBe(true);
    });

    test('delivers an event again after a handler threw, then gives up', async () => {
      configOverrides.PAYMENTS_EVENT_MAX_ATTEMPTS = 2;
      const id = await paid();
      const failing = jest.fn().mockRejectedValue(new Error('handler failed'));
      const stopFailing = onPaymentEvent('payment.succeeded', failing);

      await expect(app.events.deliver(id)).rejects.toThrow('handler failed');
      expect(app.tables.PaymentEvent.one()).toMatchObject({
        status: 'pending',
        attempts: 1,
        lastError: 'handler failed'
      });
      await expect(app.events.deliver(id)).rejects.toThrow();
      expect(app.tables.PaymentEvent.one()).toMatchObject({
        status: 'failed',
        attempts: 2
      });
      await expect(app.events.deliver(id)).resolves.toBe(false);
      expect(failing).toHaveBeenCalledTimes(2);
      stopFailing();
    });

    test('stores the message of a thrown value that is no error', async () => {
      const id = await paid();
      const stopFailing = onPaymentEvent('payment.succeeded', () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'refused';
      });

      await expect(app.events.deliver(id)).rejects.toBe('refused');
      expect(app.tables.PaymentEvent.one()).toMatchObject({
        lastError: 'refused'
      });
      stopFailing();
    });

    test('leaves an event another worker delivered first', async () => {
      const id = await paid();
      const sendEmail = jest.fn();
      define({ sendEmail }, EmailService);
      const stopRace = onPaymentEvent('payment.succeeded', () => {
        app.tables.PaymentEvent.rows[0].status = 'delivered';
      });

      await expect(app.events.deliver(id)).resolves.toBe(false);
      expect(sendEmail).not.toHaveBeenCalled();
      stopRace();
    });

    test('sends the email of the event, and logs a failing one', async () => {
      const sendEmail = jest
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('smtp down'));
      define({ sendEmail }, EmailService);
      const first = await paid();
      await expect(app.events.deliver(first)).resolves.toBe(true);
      expect(sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'ana@test.com' })
      );

      app.tables.PaymentEvent.rows[0].status = 'pending';
      await expect(app.events.deliver(first)).resolves.toBe(true);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'payment.succeeded' }),
        'Sending the email of a payment event failed'
      );
    });
  });

  describe('requeue', () => {
    test('queues the stored work older than a minute', async () => {
      const payment = await unpaid();
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      await send(emitted('payment.succeeded'));
      app.queue.jobs.length = 0;

      await expect(app.events.requeue(new Date(), 10)).resolves.toBe(0);
      const later = new Date(Date.now() + 120_000);
      await expect(app.events.requeue(later, 10)).resolves.toBe(1);
      await app.queue.run();
      app.queue.jobs.length = 0;
      await expect(app.events.requeue(later, 10)).resolves.toBe(0);

      expect(app.tables.Payment.one()).toMatchObject({ status: 'succeeded' });
      expect(types()).toEqual(['payment.succeeded']);
    });
  });

  describe('prune', () => {
    const old = async () => {
      const payment = await unpaid();
      await app.gateway.confirmPayment(payment.providerPaymentId!);
      await send(emitted('payment.succeeded'));
      await app.queue.run();
      for (const table of [
        app.tables.PaymentWebhookEvent,
        app.tables.PaymentEvent
      ]) {
        table.rows[0].createdAt = new Date(Date.now() - 100 * DAY);
      }
    };

    test('deletes the processed and delivered events past their retention', async () => {
      await old();
      app.tables.PaymentWebhookEvent.rows.push({
        id: 'failed',
        status: 'failed',
        createdAt: new Date(0)
      });

      await expect(app.events.prune(new Date())).resolves.toBe(2);

      expect(app.tables.PaymentWebhookEvent.rows).toHaveLength(1);
      expect(app.tables.PaymentEvent.rows).toHaveLength(0);
    });

    test('keeps the events without a retention', async () => {
      configOverrides.PAYMENTS_WEBHOOKS_RETENTION = 0;
      configOverrides.PAYMENTS_EVENT_RETENTION = 0;
      await old();

      await expect(app.events.prune(new Date())).resolves.toBe(0);
    });
  });

  describe('load', () => {
    test('loads the records of a subscription event through its invoice', async () => {
      app.gateway.addPrice({ id: 'price_pro', key: 'pro' });
      await app.subscriptions.syncPlans();
      const customer = await app.payments.ensureCustomer({
        userId: 1,
        email: 'ana@test.com'
      });
      await app.gateway.attachPaymentMethod(customer.providerCustomerId);
      await app.subscriptions.subscribe({ userId: 1, plan: 'pro' });
      await app.settle();

      const invoicePaid = received.find(
        (event) => event.type === 'invoice.paid'
      );
      const succeeded = received.find(
        (event) => event.type === 'payment.succeeded'
      );

      expect(invoicePaid).toMatchObject({
        invoice: { status: 'paid' },
        subscription: { planKey: 'pro' },
        customer: { id: customer.id }
      });
      expect(succeeded).toMatchObject({
        payment: { amount: 1000 },
        subscription: { planKey: 'pro' },
        paymentMethod: { last4: '4242' }
      });
    });

    test('loads an event whose records are gone', async () => {
      await expect(
        app.events.load({
          id: 'e1',
          type: 'payment.succeeded',
          provider: 'fake',
          status: 'pending',
          attempts: 0,
          userId: null,
          paymentId: 'gone',
          transactionId: 'gone',
          paymentMethodId: null,
          subscriptionId: null,
          invoiceId: 'gone',
          lastError: null,
          leasedUntil: null,
          deliveredAt: null,
          createdAt: new Date(0)
        })
      ).resolves.toEqual({
        id: 'e1',
        type: 'payment.succeeded',
        gateway: 'fake',
        userId: null,
        createdAt: new Date(0),
        customer: undefined,
        payment: undefined,
        transaction: undefined,
        paymentMethod: undefined,
        subscription: undefined,
        invoice: undefined
      });
    });
  });

  describe('with the subscriptions off', () => {
    const webhookEvent = (kind: string, payload: Record<string, unknown>) =>
      app.tables.PaymentWebhookEvent.create({
        data: {
          provider: 'fake',
          providerEventId: `evt_${kind}`,
          type: `${kind}.updated`,
          kind,
          status: 'received',
          payload
        }
      });

    beforeEach(async () => {
      app = await usePayments({ PAYMENTS_SUBSCRIPTIONS_ENABLED: false });
    });

    test('ignores the events of a subscription, and records its payment as any other one', async () => {
      const customer = await app.payments.ensureCustomer({
        userId: 1,
        email: 'ana@test.com'
      });
      await app.gateway.attachPaymentMethod(customer.providerCustomerId);
      app.gateway.addPrice({ id: 'price_pro', key: 'pro' });
      // A subscription started at the gateway itself, i.e. on its dashboard
      await app.gateway.createSubscription({
        customerId: customer.providerCustomerId,
        priceId: 'price_pro',
        idempotencyKey: 'dashboard-1'
      });

      await expect(app.settle()).resolves.toEqual([]);

      const ignored = app.tables.PaymentWebhookEvent.all().filter(
        ({ kind }) => kind === 'subscription' || kind === 'invoice'
      );
      expect(ignored.map(({ kind }) => kind)).toEqual(
        expect.arrayContaining(['subscription', 'invoice'])
      );
      for (const event of ignored) {
        expect(event).toMatchObject({ status: 'ignored', payload: null });
      }
      const payment = app.tables.Payment.one()!;
      expect(payment).toMatchObject({
        status: 'succeeded',
        customerId: customer.id,
        userId: '1'
      });
      expect(payment).not.toHaveProperty('subscriptionId');
      expect(types()).toContain('payment.succeeded');
      expect(
        types().filter((type) => /^(subscription|invoice)\./.test(type))
      ).toEqual([]);
      expect(received.at(-1)).toMatchObject({ customer: { id: customer.id } });
    });

    test('applies nothing of a subscription event stored before they were turned off', async () => {
      const subscription = await webhookEvent('subscription', {
        kind: 'subscription',
        subscription: { id: 'sub_9' }
      });
      const invoice = await webhookEvent('invoice', {
        kind: 'invoice',
        invoice: { id: 'in_9' }
      });

      await expect(
        app.events.processWebhook(subscription.id)
      ).resolves.toMatchObject({ status: 'processed' });
      await expect(
        app.events.processWebhook(invoice.id)
      ).resolves.toMatchObject({ status: 'processed' });
      expect(received).toEqual([]);
    });

    test('applies the payment of a completed checkout only', async () => {
      configOverrides.PAYMENTS_WEBHOOKS_REFETCH = false;
      // The subscription of the page is unknown to the gateway: reading it would fail
      const record = await webhookEvent('checkout', {
        kind: 'checkout',
        checkout: { id: 'cs_1', status: 'complete', subscriptionId: 'sub_9' }
      });

      await expect(app.events.processWebhook(record.id)).resolves.toMatchObject(
        { status: 'processed' }
      );
    });

    test('loads an event without the records of the subscriptions', async () => {
      const event = await app.events.load({
        id: 'e1',
        type: 'invoice.paid',
        provider: 'fake',
        status: 'pending',
        attempts: 0,
        userId: '1',
        paymentId: null,
        transactionId: null,
        paymentMethodId: null,
        subscriptionId: 's1',
        invoiceId: 'i1',
        lastError: null,
        leasedUntil: null,
        deliveredAt: null,
        createdAt: new Date(0)
      });

      expect(event.subscription).toBeUndefined();
      expect(event.invoice).toBeUndefined();
    });
  });
});
