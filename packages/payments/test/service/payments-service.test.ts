import { configOverrides, createLogger, Memory } from '@appweaver/common';
import { define } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import {
  FAKE_ACTION_METHOD,
  FAKE_DECLINED_METHOD
} from '../../gateway/fake-gateway';
import { onPaymentEvent } from '../../service/payment-handlers';
import { PaymentEvent } from '../../types';
import {
  clearPaymentOverrides,
  PaymentsApp,
  usePayments
} from '../fixtures/payments-app';

const logger = createLogger('payments');

describe('PaymentsService', () => {
  let app: PaymentsApp;
  let received: PaymentEvent[];
  let stop: () => void;

  /** A user with a saved card, the default one of their customer. */
  const withCard = async (userId: string | number = 1) => {
    const customer = await app.payments.ensureCustomer({
      userId,
      email: 'ana@test.com'
    });
    const card = await app.gateway.attachPaymentMethod(
      customer.providerCustomerId
    );
    await app.settle();
    received.length = 0;
    const method = app.tables.PaymentMethod.one({
      providerPaymentMethodId: card.id
    })!;
    return { customer, method };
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
    stop();
    jest.restoreAllMocks();
    clearPaymentOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('onInit', () => {
    test('accepts the fake gateway without a configured one', () => {
      expect(() => app.payments.onInit()).not.toThrow();
      expect(app.payments.gateways()).toEqual(['fake']);
    });

    test('refuses a default gateway that is not configured', () => {
      configOverrides.PAYMENTS_DEFAULT_GATEWAY = 'missing';

      expect(() => app.payments.onInit()).toThrow(
        expect.objectContaining({ code: 'CONFIGURATION_INVALID' })
      );
    });
  });

  describe('checkHealth', () => {
    test('checks the gateways of the config', async () => {
      await expect(app.payments.checkHealth()).resolves.toEqual({
        success: true
      });
      expect(app.payments.checkHealthConfig()).toEqual({ name: 'payments' });

      configOverrides.PAYMENTS_HEALTH_CHECK_GATEWAYS = ['fake'];
      await expect(app.payments.checkHealth()).resolves.toEqual({
        success: true
      });

      jest
        .spyOn(app.gateway, 'checkHealth')
        .mockResolvedValue({ success: false });
      await expect(app.payments.checkHealth()).resolves.toEqual({
        success: false,
        message: 'fake: failed'
      });
    });
  });

  describe('gateway', () => {
    test('returns the driver, the public key and the selected gateway', async () => {
      configOverrides.PAYMENTS_GATEWAYS = {
        eu: { driver: 'fake', publicKey: 'pk_eu', countries: ['de'] },
        us: { driver: 'fake', publicKey: 'pk_us', countries: ['US'] }
      };
      configOverrides.PAYMENTS_DEFAULT_GATEWAY = 'eu';

      await expect(app.payments.gateway()).resolves.toMatchObject({
        config: { name: 'eu' }
      });
      await expect(app.payments.gateway('us')).resolves.toMatchObject({
        config: { name: 'us' }
      });
      expect(app.payments.publicKey()).toBe('pk_eu');
      expect(app.payments.publicKey('us')).toBe('pk_us');
      expect(app.payments.selectGateway({ country: 'us' })).toBe('us');
      expect(app.payments.selectGateway()).toBe('eu');
    });
  });

  describe('ensureCustomer', () => {
    test('creates the customer of a user once, and sends the changed details', async () => {
      const update = jest.spyOn(app.gateway, 'updateCustomer');

      const created = await app.payments.ensureCustomer({
        userId: 7,
        email: 'ana@test.com'
      });
      const same = await app.payments.ensureCustomer({
        userId: '7',
        email: 'ana@test.com'
      });
      const changed = await app.payments.ensureCustomer({
        userId: 7,
        email: 'new@test.com',
        name: 'Ana',
        locale: 'hr'
      });

      expect(created).toMatchObject({
        provider: 'fake',
        userId: '7',
        email: 'ana@test.com'
      });
      expect(same.id).toBe(created.id);
      expect(update).toHaveBeenCalledTimes(1);
      expect(changed).toMatchObject({
        id: created.id,
        email: 'new@test.com',
        name: 'Ana',
        locale: 'hr'
      });
      expect(app.tables.PaymentCustomer.rows).toHaveLength(1);
      await expect(app.payments.findCustomer(7)).resolves.toMatchObject({
        id: created.id
      });
      await expect(app.payments.findCustomer(8)).resolves.toBeNull();
    });

    test('holds a lock while it creates the customer', async () => {
      const release = jest.fn(async () => true);
      const lock = jest.fn(async () => ({ release }));
      define({ lock }, Memory);

      await app.payments.ensureCustomer({ userId: 1 });

      expect(lock).toHaveBeenCalledWith(
        'payments:customer:fake:1',
        expect.any(Object)
      );
      expect(release).toHaveBeenCalledTimes(1);
    });
  });

  describe('createPayment', () => {
    test('creates a payment the client confirms', async () => {
      configOverrides.PAYMENTS_GATEWAYS = { fake: { publicKey: 'pk_fake' } };

      const { payment, nextAction } = await app.payments.createPayment({
        amount: 1999,
        currency: 'eur',
        userId: 1,
        email: 'ana@test.com',
        description: 'Order 12',
        reference: '12',
        referenceType: 'order',
        metadata: { cart: 'c1' }
      });

      expect(payment).toMatchObject({
        provider: 'fake',
        status: 'pending',
        amount: 1999,
        currency: 'EUR',
        userId: '1',
        reference: '12',
        referenceType: 'order',
        providerPaymentId: expect.stringMatching(/^pi_fake_/)
      });
      expect(nextAction).toEqual({
        type: 'confirm',
        clientSecret: expect.any(String),
        publicKey: 'pk_fake'
      });

      await app.gateway.confirmPayment(payment.providerPaymentId!);
      await app.settle();

      const paid = await app.payments.getPayment(payment.id);
      expect(paid).toMatchObject({
        status: 'succeeded',
        amountCaptured: 1999,
        paidAt: expect.any(Date),
        receiptUrl: expect.any(String)
      });
      await expect(
        app.payments.listTransactions(payment.id)
      ).resolves.toMatchObject([
        { type: 'charge', status: 'succeeded', amount: 1999, currency: 'EUR' }
      ]);
      expect(received.map((event) => event.type)).toEqual([
        'payment.succeeded'
      ]);
      expect(received[0]).toMatchObject({
        gateway: 'fake',
        userId: '1',
        payment: { id: payment.id, status: 'succeeded' },
        customer: { email: 'ana@test.com' }
      });
      await expect(app.payments.findPayments('12')).resolves.toHaveLength(1);
      await expect(
        app.payments.findPayments('12', 'invoice')
      ).resolves.toHaveLength(0);
    });

    test('charges a saved payment method at once', async () => {
      const { method } = await withCard();

      const { payment, nextAction } = await app.payments.createPayment({
        amount: 500,
        userId: 1,
        paymentMethodId: method.id,
        offSession: true
      });
      await app.settle();

      expect(payment).toMatchObject({
        status: 'succeeded',
        currency: 'USD',
        paymentMethodId: method.id
      });
      expect(nextAction).toEqual({ type: 'none' });
      expect(
        received.filter((event) => event.type === 'payment.succeeded')
      ).toHaveLength(1);
    });

    test('returns the payment of an idempotency key again', async () => {
      const create = jest.spyOn(app.gateway, 'createPayment');
      const input = { amount: 700, userId: 1, idempotencyKey: 'order-1' };

      const first = await app.payments.createPayment(input);
      const second = await app.payments.createPayment(input);

      expect(second.payment.id).toBe(first.payment.id);
      expect(second.nextAction.type).toBe('confirm');
      expect(create).toHaveBeenCalledTimes(1);
      expect(app.tables.Payment.rows).toHaveLength(1);
    });

    test.each(['createPayment', 'createCheckout'] as const)(
      'sends a %s the gateway never answered again with the key of its first call',
      async (operation) => {
        const call = jest
          .spyOn(app.gateway, operation)
          .mockRejectedValueOnce(new Error('timeout'));
        const input = { amount: 700, userId: 1, idempotencyKey: 'order-3' };

        await expect(app.payments[operation](input)).rejects.toThrow('timeout');
        const { payment, nextAction } = await app.payments[operation](input);
        await app.payments[operation](input);

        expect(nextAction.type).toBe(
          operation === 'createPayment' ? 'confirm' : 'redirect'
        );
        expect(app.tables.Payment.rows).toHaveLength(1);
        expect(call.mock.calls.map(([sent]) => sent.idempotencyKey)).toEqual(
          Array(2).fill(
            `${operation === 'createPayment' ? 'payment' : 'checkout'}-${payment.id}`
          )
        );
      }
    );

    test('never sends a payment again after the gateway may have forgotten its key', async () => {
      const call = jest
        .spyOn(app.gateway, 'createPayment')
        .mockRejectedValueOnce(new Error('timeout'));
      const input = { amount: 700, idempotencyKey: 'order-4' };
      await expect(app.payments.createPayment(input)).rejects.toThrow();
      app.tables.Payment.rows[0].createdAt = new Date(Date.now() - 86_400_000);

      await expect(app.payments.createPayment(input)).rejects.toMatchObject({
        code: 'PAYMENT_INVALID_STATE'
      });
      expect(call).toHaveBeenCalledTimes(1);
    });

    test('refuses the key of a payment of another amount, currency or user', async () => {
      const input = { amount: 700, userId: 1, idempotencyKey: 'order-9' };
      const first = await app.payments.createPayment(input);

      for (const other of [
        { ...input, amount: 1 },
        { ...input, currency: 'EUR' },
        { ...input, userId: 2 },
        { amount: 700, idempotencyKey: 'order-9' }
      ]) {
        await expect(app.payments.createPayment(other)).rejects.toMatchObject({
          code: 'PAYMENT_REQUEST_INVALID',
          details: {
            gateway: 'fake',
            operation: 'createPayment',
            param: 'idempotencyKey'
          }
        });
      }
      await expect(
        app.payments.createCheckout({ ...input, userId: 2 })
      ).rejects.toMatchObject({ details: { operation: 'createCheckout' } });
      await expect(app.payments.createPayment(input)).resolves.toMatchObject({
        payment: { id: first.payment.id }
      });
    });

    test('returns the payment another call created with the key first', async () => {
      const input = { amount: 700, idempotencyKey: 'order-2' };
      const first = await app.payments.createPayment(input);
      // The second call misses the first one, then loses on the unique key
      const find = app.tables.Payment.findFirst;
      app.tables.Payment.findFirst = jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockImplementation(find);

      const second = await app.payments.createPayment(input);

      expect(second.payment.id).toBe(first.payment.id);
    });

    test('records a declined payment and throws', async () => {
      const { customer } = await withCard();
      app.tables.PaymentMethod.rows.push({
        id: 'declined',
        provider: 'fake',
        providerPaymentMethodId: FAKE_DECLINED_METHOD,
        customerId: customer.id,
        userId: '1',
        type: 'card'
      });

      await expect(
        app.payments.createPayment({
          amount: 900,
          userId: 1,
          paymentMethodId: 'declined'
        })
      ).rejects.toMatchObject({
        code: 'PAYMENT_DECLINED',
        details: { declineCode: 'generic_decline' }
      });
      await app.settle();

      expect(app.tables.Payment.one()).toMatchObject({
        status: 'failed',
        failureCode: 'generic_decline'
      });
      expect(received.map((event) => event.type)).toEqual(['payment.failed']);
    });

    test('throws for a payment the gateway returns as failed', async () => {
      jest.spyOn(app.gateway, 'createPayment').mockResolvedValue({
        id: 'pi_failed',
        status: 'failed',
        amount: 900,
        currency: 'USD',
        amountCaptured: 0,
        amountRefunded: 0,
        livemode: false,
        nextAction: { type: 'none' },
        metadata: {},
        chargeId: 'ch_failed',
        failureCode: 'insufficient_funds',
        failureMessage: 'Insufficient funds.'
      });

      await expect(
        app.payments.createPayment({ amount: 900 })
      ).rejects.toMatchObject({
        code: 'PAYMENT_DECLINED',
        message: 'Insufficient funds.',
        details: { declineCode: 'insufficient_funds' }
      });
      expect(app.tables.PaymentTransaction.one()).toMatchObject({
        type: 'charge',
        status: 'failed',
        failureReason: 'Insufficient funds.'
      });
    });

    test('keeps the payment pending when the gateway fails', async () => {
      jest
        .spyOn(app.gateway, 'createPayment')
        .mockRejectedValue(new Error('socket hang up'));

      await expect(app.payments.createPayment({ amount: 900 })).rejects.toThrow(
        'socket hang up'
      );

      expect(app.tables.Payment.one()).toMatchObject({ status: 'pending' });
      expect(app.tables.Payment.one()!.providerPaymentId).toBeUndefined();
    });

    test('asks the client to confirm a payment the bank holds', async () => {
      const { customer } = await withCard();
      app.tables.PaymentMethod.rows.push({
        id: 'action',
        provider: 'fake',
        providerPaymentMethodId: FAKE_ACTION_METHOD,
        customerId: customer.id,
        userId: '1',
        type: 'card'
      });

      const { payment, nextAction } = await app.payments.createPayment({
        amount: 900,
        userId: 1,
        paymentMethodId: 'action'
      });
      await app.settle();

      expect(payment.status).toBe('requiresAction');
      expect(nextAction.type).toBe('confirm');
      expect(received.map((event) => event.type)).toEqual([
        'payment.requiresAction'
      ]);
    });

    test('validates the amount, the currency and the payment method', async () => {
      configOverrides.PAYMENTS_CURRENCIES = ['eur', 'USD'];

      await expect(
        app.payments.createPayment({ amount: 0 })
      ).rejects.toMatchObject({ code: 'PAYMENT_AMOUNT_INVALID' });
      await expect(
        app.payments.createPayment({ amount: 10, currency: 'GBP' })
      ).rejects.toMatchObject({
        code: 'PAYMENT_CURRENCY_UNSUPPORTED',
        details: { currency: 'GBP' }
      });
      await expect(
        app.payments.createPayment({
          amount: 10,
          userId: 1,
          paymentMethodId: 'none'
        })
      ).rejects.toMatchObject({ code: 'PAYMENT_METHOD_NOT_FOUND' });
      await expect(
        app.payments.createPayment({ amount: 10, paymentMethodId: 'none' })
      ).rejects.toMatchObject({ code: 'PAYMENT_METHOD_NOT_FOUND' });
      await expect(
        app.payments.createPayment({ amount: 10, gateway: 'missing' })
      ).rejects.toMatchObject({ code: 'PAYMENT_GATEWAY_UNKNOWN' });
    });

    test('refuses a manual capture of a gateway without it', async () => {
      jest.spyOn(app.gateway, 'supports').mockReturnValue(false);

      await expect(
        app.payments.createPayment({ amount: 10, captureMethod: 'manual' })
      ).rejects.toMatchObject({
        code: 'PAYMENT_CAPABILITY_UNSUPPORTED',
        details: { gateway: 'fake', capability: 'manualCapture' }
      });
    });

    test('routes a payment to the gateway of its country', async () => {
      configOverrides.PAYMENTS_GATEWAYS = {
        eu: { driver: 'fake', countries: ['DE'] },
        us: { driver: 'fake', countries: ['US'] }
      };
      configOverrides.PAYMENTS_DEFAULT_GATEWAY = 'eu';

      const { payment } = await app.payments.createPayment({
        amount: 100,
        userId: 1,
        country: 'US'
      });

      expect(payment.provider).toBe('us');
      expect(app.tables.PaymentCustomer.one()).toMatchObject({
        provider: 'us'
      });
    });
  });

  describe('capturePayment', () => {
    const authorize = async () => {
      const { method } = await withCard();
      const { payment } = await app.payments.createPayment({
        amount: 1000,
        userId: 1,
        paymentMethodId: method.id,
        captureMethod: 'manual'
      });
      await app.settle();
      return payment;
    };

    test('takes a part of an authorized payment', async () => {
      const payment = await authorize();
      expect(payment.status).toBe('authorized');

      const captured = await app.payments.capturePayment(payment.id, 600);
      await app.settle();

      expect(captured).toMatchObject({
        status: 'succeeded',
        amountCaptured: 600
      });
      await expect(
        app.payments.listTransactions(payment.id)
      ).resolves.toMatchObject([
        { type: 'authorization', status: 'succeeded', amount: 1000 },
        { type: 'capture', status: 'succeeded', amount: 600 }
      ]);
      expect(received.map((event) => event.type)).toEqual([
        'payment.authorized',
        'payment.succeeded'
      ]);
    });

    test('refuses a payment that is not authorized or an amount above it', async () => {
      const payment = await authorize();

      await expect(
        app.payments.capturePayment(payment.id, 1001)
      ).rejects.toMatchObject({ code: 'PAYMENT_AMOUNT_INVALID' });
      await app.payments.capturePayment(payment.id);
      await expect(
        app.payments.capturePayment(payment.id)
      ).rejects.toMatchObject({
        code: 'PAYMENT_INVALID_STATE',
        details: { status: 'succeeded', action: 'capture' }
      });
      await expect(app.payments.capturePayment('none')).rejects.toMatchObject({
        code: 'PAYMENT_NOT_FOUND'
      });
    });

    test('releases a canceled authorization', async () => {
      const payment = await authorize();

      const canceled = await app.payments.cancelPayment(payment.id);

      expect(canceled).toMatchObject({
        status: 'canceled',
        canceledAt: expect.any(Date)
      });
      expect(
        app.tables.PaymentTransaction.one({ type: 'authorization' })
      ).toMatchObject({ status: 'canceled' });
    });
  });

  describe('cancelPayment', () => {
    test('cancels a payment at the gateway', async () => {
      const { payment } = await app.payments.createPayment({ amount: 300 });

      const canceled = await app.payments.cancelPayment(payment.id);
      await app.settle();

      expect(canceled.status).toBe('canceled');
      expect(received.map((event) => event.type)).toEqual(['payment.canceled']);
      await expect(
        app.payments.cancelPayment(payment.id)
      ).rejects.toMatchObject({ code: 'PAYMENT_INVALID_STATE' });
    });

    test('closes the hosted page of a canceled payment', async () => {
      const { payment } = await app.payments.createCheckout({ amount: 300 });

      const canceled = await app.payments.cancelPayment(payment.id);
      await app.settle();

      expect(canceled).toMatchObject({
        status: 'canceled',
        canceledAt: expect.any(Date)
      });
      await expect(
        app.gateway.getCheckout(payment.providerCheckoutId!)
      ).resolves.toMatchObject({ status: 'expired' });
      // The page cannot be paid anymore
      await app.gateway.completeCheckout(payment.providerCheckoutId!);
      await app.settle();
      expect(app.tables.Payment.one()).toMatchObject({
        status: 'canceled',
        amountCaptured: 0
      });
      expect(received.map((event) => event.type)).toEqual(['payment.canceled']);
    });

    test('refuses to cancel a payment paid on its page in the meantime', async () => {
      const { payment } = await app.payments.createCheckout({ amount: 300 });
      const { onFakePaymentEvent } = await import('../../gateway/fake-gateway');
      // The webhooks of the paid page are still on their way
      onFakePaymentEvent(undefined);
      await app.gateway.completeCheckout(payment.providerCheckoutId!);

      await expect(
        app.payments.cancelPayment(payment.id)
      ).rejects.toMatchObject({
        code: 'PAYMENT_INVALID_STATE',
        details: { status: 'succeeded' }
      });
      await app.settle();

      expect(app.tables.Payment.one()).toMatchObject({
        status: 'succeeded',
        amountCaptured: 300
      });
      expect(received.map((event) => event.type)).toEqual([
        'payment.succeeded'
      ]);
    });

    test('cancels the payment a closed page left open at the gateway', async () => {
      const { payment } = await app.payments.createCheckout({ amount: 300 });
      // A page whose payment the gateway created with it, as some providers do
      const pending = await app.gateway.createPayment({
        amount: 300,
        currency: 'USD',
        captureMethod: 'automatic',
        idempotencyKey: 'page-payment'
      });
      jest.spyOn(app.gateway, 'expireCheckout').mockResolvedValueOnce({
        id: payment.providerCheckoutId!,
        status: 'expired',
        paymentId: pending.id
      });
      jest.spyOn(app.gateway, 'getCheckout').mockResolvedValueOnce({
        id: payment.providerCheckoutId!,
        status: 'expired',
        paymentId: pending.id
      });

      const canceled = await app.payments.cancelPayment(payment.id);

      expect(canceled).toMatchObject({
        status: 'canceled',
        providerPaymentId: pending.id
      });
      await expect(app.gateway.getPayment(pending.id)).resolves.toMatchObject({
        status: 'canceled'
      });
    });

    test('cancels a payment that never reached the gateway', async () => {
      jest
        .spyOn(app.gateway, 'createPayment')
        .mockRejectedValueOnce(new Error('down'));
      await expect(
        app.payments.createPayment({ amount: 300 })
      ).rejects.toThrow();
      const { id } = app.tables.Payment.one()!;

      const canceled = await app.payments.cancelPayment(id);
      await app.settle();

      expect(canceled.status).toBe('canceled');
      expect(received.map((event) => event.type)).toEqual(['payment.canceled']);
    });
  });

  describe('refundPayment', () => {
    const pay = async () => {
      const { method } = await withCard();
      const { payment } = await app.payments.createPayment({
        amount: 1000,
        userId: 1,
        paymentMethodId: method.id
      });
      await app.settle();
      received.length = 0;
      return payment;
    };

    test('refunds a part, then the rest of a payment', async () => {
      const payment = await pay();

      const partial = await app.payments.refundPayment(payment.id, {
        amount: 400,
        reason: 'Damaged'
      });
      const rest = await app.payments.refundPayment(payment.id);
      await app.settle();

      expect(partial).toMatchObject({
        type: 'refund',
        status: 'succeeded',
        amount: 400,
        reason: 'Damaged'
      });
      expect(rest.amount).toBe(600);
      await expect(app.payments.getPayment(payment.id)).resolves.toMatchObject({
        status: 'succeeded',
        amountRefunded: 1000
      });
      expect(received.map((event) => event.type)).toEqual([
        'refund.succeeded',
        'refund.succeeded'
      ]);
      expect(received[0].transaction).toMatchObject({ amount: 400 });
    });

    test('counts a pending refund as refunded, never making the next one with its key', async () => {
      const payment = await pay();
      const refundPayment = jest.spyOn(app.gateway, 'refundPayment');
      refundPayment.mockResolvedValueOnce({
        id: 're_pending',
        paymentId: payment.providerPaymentId!,
        amount: 500,
        currency: 'USD',
        status: 'pending'
      });

      const pending = await app.payments.refundPayment(payment.id, {
        amount: 500
      });
      const second = await app.payments.refundPayment(payment.id, {
        amount: 500
      });

      expect(pending).toMatchObject({ status: 'pending', amount: 500 });
      expect(second).toMatchObject({ status: 'succeeded', amount: 500 });
      expect(second.id).not.toBe(pending.id);
      expect(
        refundPayment.mock.calls.map(([input]) => input.idempotencyKey)
      ).toEqual([`refund-${payment.id}-0-500`, `refund-${payment.id}-500-500`]);
      await expect(
        app.payments.refundPayment(payment.id, { amount: 1 })
      ).rejects.toMatchObject({ code: 'PAYMENT_REFUND_EXCEEDED' });
    });

    test('makes the refund of an idempotency key once', async () => {
      const payment = await pay();

      const first = await app.payments.refundPayment(payment.id, {
        amount: 100,
        idempotencyKey: 'r1'
      });
      const second = await app.payments.refundPayment(payment.id, {
        amount: 100,
        idempotencyKey: 'r1'
      });

      expect(second.id).toBe(first.id);
      await expect(app.payments.getPayment(payment.id)).resolves.toMatchObject({
        amountRefunded: 100
      });
    });

    test('refuses a refund above what is left or of an unpaid payment', async () => {
      const payment = await pay();
      const { payment: unpaid } = await app.payments.createPayment({
        amount: 50
      });

      await expect(
        app.payments.refundPayment(payment.id, { amount: 1001 })
      ).rejects.toMatchObject({
        code: 'PAYMENT_REFUND_EXCEEDED',
        details: { amount: 1001, refundable: 1000 }
      });
      await expect(
        app.payments.refundPayment(payment.id, { amount: -1 })
      ).rejects.toMatchObject({ code: 'PAYMENT_AMOUNT_INVALID' });
      await expect(app.payments.refundPayment(unpaid.id)).rejects.toMatchObject(
        { code: 'PAYMENT_INVALID_STATE' }
      );
    });
  });

  describe('held payments', () => {
    /** A payment of 1000 its gateway charges or authorizes 1200 for, held for the mismatch. */
    const held = async (captureMethod?: 'manual') => {
      const { method } = await withCard();
      const createPayment = app.gateway.createPayment.bind(app.gateway);
      jest
        .spyOn(app.gateway, 'createPayment')
        .mockImplementationOnce((input) =>
          createPayment({ ...input, amount: 1200 })
        );
      const { payment } = await app.payments.createPayment({
        amount: 1000,
        userId: 1,
        paymentMethodId: method.id,
        captureMethod
      });
      await app.settle();
      expect(payment).toMatchObject({
        status: 'processing',
        failureCode: 'amount_mismatch'
      });
      received.length = 0;
      return payment;
    };

    test('refunds a part of what the gateway took, the payment staying held', async () => {
      const payment = await held();

      const refund = await app.payments.refundPayment(payment.id, {
        amount: 200
      });
      await app.settle();

      expect(refund).toMatchObject({ status: 'succeeded', amount: 200 });
      expect(app.tables.Payment.one()).toMatchObject({
        status: 'processing',
        failureCode: 'amount_mismatch',
        amountRefunded: 200
      });
      await expect(
        app.payments.refundPayment(payment.id, { amount: 1001 })
      ).rejects.toMatchObject({
        code: 'PAYMENT_REFUND_EXCEEDED',
        details: { refundable: 1000 }
      });
      expect(received.map((event) => event.type)).toEqual(['refund.succeeded']);
    });

    test('accepts a payment at what the gateway took, refunded and paid as usual', async () => {
      const payment = await held();
      await app.payments.refundPayment(payment.id, { amount: 200 });

      const accepted = await app.payments.acceptPayment(payment.id);
      await app.settle();

      expect(accepted).toMatchObject({
        status: 'succeeded',
        amount: 1200,
        amountCaptured: 1200,
        amountRefunded: 200,
        failureCode: null
      });
      expect(received.map((event) => event.type)).toEqual([
        'refund.succeeded',
        'payment.succeeded'
      ]);
      await expect(
        app.payments.refundPayment(payment.id)
      ).resolves.toMatchObject({ amount: 1000 });
      await expect(
        app.payments.acceptPayment(payment.id)
      ).rejects.toMatchObject({
        code: 'PAYMENT_INVALID_STATE',
        details: { status: 'succeeded', action: 'accept' }
      });
    });

    test('accepts an authorization of another amount, captured afterwards', async () => {
      const payment = await held('manual');

      const accepted = await app.payments.acceptPayment(payment.id);
      const captured = await app.payments.capturePayment(payment.id);

      expect(accepted).toMatchObject({ status: 'authorized', amount: 1200 });
      expect(captured).toMatchObject({
        status: 'succeeded',
        amountCaptured: 1200
      });
    });

    test('cancels a payment, giving back what is left of what the gateway took', async () => {
      const payment = await held();
      await app.payments.refundPayment(payment.id, { amount: 200 });

      const canceled = await app.payments.cancelPayment(payment.id);
      await app.settle();

      expect(canceled).toMatchObject({
        status: 'canceled',
        canceledAt: expect.any(Date),
        failureCode: 'amount_mismatch'
      });
      await expect(
        app.payments.listTransactions(payment.id)
      ).resolves.toMatchObject([
        { type: 'refund', amount: 200 },
        { type: 'refund', amount: 1000 }
      ]);
      await expect(
        app.gateway.getPayment(payment.providerPaymentId!)
      ).resolves.toMatchObject({ amountRefunded: 1200 });
      expect(received.map((event) => event.type)).toEqual([
        'refund.succeeded',
        'refund.succeeded',
        'payment.canceled'
      ]);
    });

    test('cancels a payment refunded on the dashboard of the gateway', async () => {
      const payment = await held();
      await app.gateway.refundPayment({
        paymentId: payment.providerPaymentId!,
        idempotencyKey: 'dashboard'
      });
      await app.settle();
      const refundPayment = jest.spyOn(app.gateway, 'refundPayment');

      const canceled = await app.payments.cancelPayment(payment.id);

      expect(canceled.status).toBe('canceled');
      expect(refundPayment).not.toHaveBeenCalled();
    });

    test('releases an authorization of another amount', async () => {
      const payment = await held('manual');

      const canceled = await app.payments.cancelPayment(payment.id);

      expect(canceled).toMatchObject({
        status: 'canceled',
        failureCode: 'amount_mismatch'
      });
      await expect(
        app.gateway.getPayment(payment.providerPaymentId!)
      ).resolves.toMatchObject({ status: 'canceled' });
    });

    test('refuses to accept a payment that is not held', async () => {
      const { payment } = await app.payments.createPayment({ amount: 300 });

      await expect(
        app.payments.acceptPayment(payment.id)
      ).rejects.toMatchObject({
        code: 'PAYMENT_INVALID_STATE',
        details: { status: 'pending', action: 'accept' }
      });
    });
  });

  describe('createCheckout', () => {
    test('pays on the page of the gateway', async () => {
      const { payment, nextAction } = await app.payments.createCheckout({
        amount: 2500,
        currency: 'EUR',
        userId: 1,
        description: 'Order 7',
        reference: '7'
      });

      expect(payment).toMatchObject({
        status: 'pending',
        providerCheckoutId: expect.stringMatching(/^cs_fake_/)
      });
      expect(payment.providerPaymentId ?? null).toBeNull();
      expect(nextAction).toEqual({
        type: 'redirect',
        url: expect.stringContaining(payment.providerCheckoutId!)
      });
      expect(
        app.gateway.checkoutInput(payment.providerCheckoutId!)
      ).toMatchObject({ successUrl: app.payments.returnUrl(payment.id) });
      await expect(app.payments.syncPayment(payment.id)).resolves.toMatchObject(
        { payment: { status: 'pending' }, nextAction: { type: 'redirect' } }
      );

      await app.gateway.completeCheckout(payment.providerCheckoutId!);
      await app.settle();

      await expect(app.payments.getPayment(payment.id)).resolves.toMatchObject({
        status: 'succeeded',
        amountCaptured: 2500,
        providerPaymentId: expect.stringMatching(/^pi_fake_/)
      });
      expect(app.tables.Payment.rows).toHaveLength(1);
      expect(received.map((event) => event.type)).toEqual([
        'payment.succeeded'
      ]);
    });

    test('reads a paid checkout when the customer is back before the webhook', async () => {
      const { payment } = await app.payments.createCheckout({ amount: 2500 });
      app.events.onInit = jest.fn();
      const { onFakePaymentEvent } = await import('../../gateway/fake-gateway');
      onFakePaymentEvent(undefined);
      await app.gateway.completeCheckout(payment.providerCheckoutId!);

      const synced = await app.payments.syncPayment(payment.id);

      expect(synced.payment.status).toBe('succeeded');
      expect(synced.nextAction).toEqual({ type: 'none' });
    });

    test('cancels the payment of an expired checkout', async () => {
      const first = await app.payments.createCheckout({ amount: 100 });
      const second = await app.payments.createCheckout({ amount: 100 });
      const { onFakePaymentEvent } = await import('../../gateway/fake-gateway');

      await app.gateway.completeCheckout(
        first.payment.providerCheckoutId!,
        'expired'
      );
      await app.settle();
      onFakePaymentEvent(undefined);
      await app.gateway.completeCheckout(
        second.payment.providerCheckoutId!,
        'expired'
      );
      const synced = await app.payments.syncPayment(second.payment.id);
      await app.settle();

      await expect(
        app.payments.getPayment(first.payment.id)
      ).resolves.toMatchObject({ status: 'canceled' });
      expect(synced).toMatchObject({
        payment: { status: 'canceled' },
        nextAction: { type: 'none' }
      });
      expect(received.map((event) => event.type)).toEqual([
        'payment.canceled',
        'payment.canceled'
      ]);
    });

    test('returns the checkout of an idempotency key again', async () => {
      const input = { amount: 100, idempotencyKey: 'c1' };

      const first = await app.payments.createCheckout(input);
      const second = await app.payments.createCheckout(input);

      expect(second.payment.id).toBe(first.payment.id);
      expect(second.nextAction).toEqual(first.nextAction);
    });

    test('refuses a gateway without hosted pages', async () => {
      jest.spyOn(app.gateway, 'supports').mockReturnValue(false);

      await expect(
        app.payments.createCheckout({ amount: 100 })
      ).rejects.toMatchObject({ code: 'PAYMENT_CAPABILITY_UNSUPPORTED' });
    });
  });

  describe('payment methods', () => {
    test('saves a payment method with a setup', async () => {
      const action = await app.payments.createSetup({ userId: 1 });
      expect(action).toMatchObject({ type: 'confirm' });

      const setupId = (action as { clientSecret: string }).clientSecret.replace(
        /_secret.*$/,
        ''
      );
      await app.gateway.confirmSetup(setupId);
      await app.settle();

      const methods = await app.payments.listPaymentMethods(1);
      expect(methods).toMatchObject([
        { type: 'card', brand: 'visa', last4: '4242', isDefault: true }
      ]);
      expect(app.tables.PaymentCustomer.one()).toMatchObject({
        defaultPaymentMethodId: methods[0].id
      });
      expect(received.map((event) => event.type)).toEqual([
        'paymentMethod.attached'
      ]);
      await expect(
        app.payments.listPaymentMethods(1, 'other')
      ).resolves.toEqual([]);
    });

    test('sets the default payment method and detaches one', async () => {
      const { customer, method } = await withCard();
      const second = await app.gateway.attachPaymentMethod(
        customer.providerCustomerId,
        { last4: '0005' }
      );
      await app.settle();
      const other = app.tables.PaymentMethod.one({
        providerPaymentMethodId: second.id
      })!;
      expect(other.isDefault).toBe(false);

      const changed = await app.payments.setDefaultPaymentMethod(other.id);
      expect(changed.isDefault).toBe(true);
      expect(app.tables.PaymentMethod.one({ id: method.id })).toMatchObject({
        isDefault: false
      });

      await app.payments.detachPaymentMethod(other.id);
      await app.settle();

      expect(app.tables.PaymentMethod.rows).toHaveLength(1);
      expect(app.tables.PaymentCustomer.one()).toMatchObject({
        defaultPaymentMethodId: null
      });
      expect(
        received.filter((event) => event.type === 'paymentMethod.detached')
      ).toHaveLength(1);
      await expect(
        app.payments.detachPaymentMethod(other.id)
      ).rejects.toMatchObject({ code: 'PAYMENT_METHOD_NOT_FOUND' });
    });

    test('reads the payment methods of a customer from the gateway', async () => {
      const { customer, method } = await withCard();
      const { onFakePaymentEvent } = await import('../../gateway/fake-gateway');
      onFakePaymentEvent(undefined);
      await app.gateway.attachPaymentMethod(customer.providerCustomerId, {
        last4: '1111'
      });
      await app.gateway.detachPaymentMethod(method.providerPaymentMethodId);

      const methods = await app.payments.syncPaymentMethods(customer);

      expect(methods).toMatchObject([{ last4: '1111' }]);
    });
  });

  describe('reconcile', () => {
    test('reads the stale payments again and cancels the ones left unpaid', async () => {
      const { onFakePaymentEvent } = await import('../../gateway/fake-gateway');
      onFakePaymentEvent(undefined);
      const paid = await app.payments.createPayment({ amount: 100 });
      const open = await app.payments.createPayment({ amount: 200 });
      const old = await app.payments.createPayment({ amount: 300 });
      const fresh = await app.payments.createPayment({ amount: 400 });
      await app.gateway.confirmPayment(paid.payment.providerPaymentId!);
      const hour = 3_600_000;
      const now = new Date();
      for (const row of app.tables.Payment.rows) {
        row.updatedAt = new Date(now.valueOf() - hour);
      }
      app.tables.Payment.rows.find(
        (row) => row.id === old.payment.id
      )!.createdAt = new Date(now.valueOf() - 48 * hour);
      app.tables.Payment.rows.find(
        (row) => row.id === fresh.payment.id
      )!.updatedAt = now;

      const handled = await app.payments.reconcile(now, 10);

      expect(handled).toBe(3);
      expect(
        app.tables.Payment.all().map((row) => [row.amount, row.status])
      ).toEqual([
        [100, 'succeeded'],
        [200, 'pending'],
        [300, 'canceled'],
        [400, 'pending']
      ]);
      expect(
        app.tables.Payment.one({ id: open.payment.id })!.updatedAt
      ).toEqual(now);
    });

    test('goes on after a payment that cannot be read', async () => {
      const { payment } = await app.payments.createPayment({ amount: 100 });
      app.tables.Payment.rows[0].updatedAt = new Date(0);
      jest
        .spyOn(app.gateway, 'getPayment')
        .mockRejectedValue(new Error('timeout'));

      await expect(app.payments.reconcile(new Date(), 10)).resolves.toBe(0);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ payment: payment.id }),
        'Payment not reconciled'
      );
    });
  });
});
