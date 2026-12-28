import { prismaError, resetContext } from '@appweaver/testing';
import { PaymentStore } from '../../service/payment-store';
import {
  AMOUNT_MISMATCH,
  PAYMENT_METADATA_KEY,
  PaymentSync,
  SUBSCRIPTION_METADATA_KEY
} from '../../service/payment-sync';
import {
  GatewayInvoice,
  GatewayPayment,
  GatewayPaymentMethod,
  GatewayRefund,
  GatewaySubscription,
  PaymentRecord
} from '../../types';
import {
  clearPaymentOverrides,
  PaymentsApp,
  usePayments
} from '../fixtures/payments-app';

const gatewayPayment = (
  payment: Partial<GatewayPayment> = {}
): GatewayPayment => ({
  id: 'pi_1',
  status: 'succeeded',
  amount: 1000,
  currency: 'USD',
  amountCaptured: 1000,
  amountRefunded: 0,
  livemode: false,
  nextAction: { type: 'none' },
  metadata: {},
  ...payment
});

const gatewaySubscription = (
  subscription: Partial<GatewaySubscription> = {}
): GatewaySubscription => ({
  id: 'sub_1',
  status: 'active',
  customerId: 'cus_1',
  priceId: 'price_pro',
  quantity: 1,
  cancelAtPeriodEnd: false,
  livemode: false,
  nextAction: { type: 'none' },
  metadata: {},
  currentPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
  currentPeriodEnd: new Date('2027-01-01T00:00:00.000Z'),
  ...subscription
});

const gatewayInvoice = (
  invoice: Partial<GatewayInvoice> = {}
): GatewayInvoice => ({
  id: 'in_1',
  status: 'open',
  customerId: 'cus_1',
  amountDue: 1000,
  amountPaid: 0,
  currency: 'USD',
  attemptCount: 0,
  livemode: false,
  ...invoice
});

const gatewayMethod = (
  method: Partial<GatewayPaymentMethod> = {}
): GatewayPaymentMethod => ({
  id: 'pm_1',
  type: 'card',
  customerId: 'cus_1',
  brand: 'visa',
  last4: '4242',
  ...method
});

const gatewayRefund = (refund: Partial<GatewayRefund> = {}): GatewayRefund => ({
  id: 're_1',
  paymentId: 'pi_1',
  status: 'succeeded',
  amount: 400,
  currency: 'USD',
  ...refund
});

describe('PaymentSync', () => {
  let app: PaymentsApp;
  let sync: PaymentSync;

  const row = (table: string, data: Record<string, unknown>) =>
    app.tables[table].create({ data });

  const customer = () =>
    row('PaymentCustomer', {
      provider: 'fake',
      providerCustomerId: 'cus_1',
      userId: '1'
    });

  /** A record of the payment `pi_1`, as the application created it. */
  const payment = (data: Record<string, unknown> = {}) =>
    row('Payment', {
      provider: 'fake',
      providerPaymentId: 'pi_1',
      status: 'pending',
      amount: 1000,
      currency: 'USD',
      userId: '1',
      ...data
    });

  const types = (events: { type: string }[]) =>
    events.map((event) => event.type);

  /** Has the next compare-and-set of a table find its record changed by another call. */
  const loseRace = (table: string) => {
    const update = app.tables[table].updateMany;
    app.tables[table].updateMany = jest.fn(async () => {
      app.tables[table].updateMany = update;
      return { count: 0 };
    });
  };

  const conflict = () => prismaError('P2002', 'Unique constraint failed');

  beforeEach(async () => {
    app = await usePayments();
    sync = new PaymentSync(new PaymentStore());
  });

  afterEach(() => {
    clearPaymentOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('apply', () => {
    test('marks a customer deleted at the gateway', async () => {
      await customer();

      await expect(
        sync.apply('fake', {
          kind: 'customer',
          customerId: 'cus_1',
          deleted: true
        })
      ).resolves.toEqual([]);

      expect(app.tables.PaymentCustomer.one()).toMatchObject({
        deletedAtProvider: expect.any(Date)
      });
    });

    test('ignores an event of no use', async () => {
      await expect(sync.apply('fake', { kind: 'ignored' })).resolves.toEqual(
        []
      );
    });

    test('applies each kind of object', async () => {
      await customer();
      await payment();

      const events = [
        ...(await sync.apply('fake', {
          kind: 'paymentMethod',
          paymentMethod: gatewayMethod()
        })),
        ...(await sync.apply('fake', {
          kind: 'payment',
          payment: gatewayPayment()
        })),
        ...(await sync.apply('fake', {
          kind: 'refund',
          refund: gatewayRefund()
        })),
        ...(await sync.apply('fake', {
          kind: 'dispute',
          dispute: {
            id: 'dp_1',
            paymentId: 'pi_1',
            status: 'lost',
            amount: 600,
            currency: 'USD'
          }
        })),
        ...(await sync.apply('fake', {
          kind: 'subscription',
          subscription: gatewaySubscription(),
          trialWillEnd: true
        })),
        ...(await sync.apply('fake', {
          kind: 'invoice',
          invoice: gatewayInvoice({ status: 'paid', amountPaid: 1000 })
        }))
      ];

      expect(types(events)).toEqual([
        'paymentMethod.attached',
        'payment.succeeded',
        'refund.succeeded',
        'dispute.opened',
        'dispute.closed',
        'subscription.created',
        'subscription.trialWillEnd',
        'invoice.paid'
      ]);
      expect(app.tables.Payment.one()).toMatchObject({
        amountRefunded: 400,
        disputed: true
      });
    });
  });

  describe('applyPayment', () => {
    test('ignores a payment of no known customer', async () => {
      await expect(
        sync.applyPayment('fake', gatewayPayment({ customerId: 'cus_9' }))
      ).resolves.toEqual({ record: null, events: [] });
      await expect(
        sync.applyPayment('fake', gatewayPayment())
      ).resolves.toEqual({ record: null, events: [] });
    });

    test('records a payment the gateway made for a known customer', async () => {
      const { id: customerId } = await customer();
      const subscription = await row('PaymentSubscription', {
        provider: 'fake',
        providerSubscriptionId: 'sub_1',
        status: 'active',
        customerId,
        providerPriceId: 'price_pro'
      });
      await row('PaymentInvoice', {
        provider: 'fake',
        providerInvoiceId: 'in_1',
        status: 'open',
        currency: 'USD'
      });

      const { record, events } = await sync.applyPayment(
        'fake',
        gatewayPayment({
          customerId: 'cus_1',
          subscriptionId: 'sub_1',
          invoiceId: 'in_1',
          chargeId: 'ch_1',
          fee: 59,
          paymentMethod: gatewayMethod()
        })
      );

      expect(record).toMatchObject({
        status: 'succeeded',
        userId: '1',
        customerId,
        subscriptionId: subscription.id,
        paymentMethodId: app.tables.PaymentMethod.one()!.id,
        paidAt: expect.any(Date)
      });
      expect(types(events)).toEqual(['payment.succeeded']);
      expect(app.tables.PaymentInvoice.one()).toMatchObject({
        paymentId: record!.id
      });
      expect(app.tables.PaymentTransaction.one()).toMatchObject({
        type: 'charge',
        providerTransactionId: 'ch_1',
        fee: 59
      });
    });

    test('finds the record the metadata names when the webhook comes first', async () => {
      const local = await payment({ providerPaymentId: null });
      const other = await payment({
        providerPaymentId: null,
        provider: 'other'
      });

      const named = await sync.applyPayment(
        'fake',
        gatewayPayment({ metadata: { [PAYMENT_METADATA_KEY]: local.id } })
      );
      const foreign = await sync.applyPayment(
        'fake',
        gatewayPayment({
          id: 'pi_2',
          metadata: { [PAYMENT_METADATA_KEY]: other.id }
        })
      );

      expect(named.record).toMatchObject({
        id: local.id,
        providerPaymentId: 'pi_1',
        status: 'succeeded'
      });
      expect(foreign.record).toBeNull();
    });

    test('pays a payment closed here before its gateway ever answered, unlike one canceled there', async () => {
      const lost = await payment({
        providerPaymentId: null,
        status: 'canceled',
        canceledAt: new Date()
      });
      const canceled = await payment({
        providerPaymentId: 'pi_2',
        status: 'canceled'
      });
      const held = await payment({
        providerPaymentId: null,
        status: 'canceled'
      });

      const paid = await sync.applyPayment(
        'fake',
        gatewayPayment({ metadata: { [PAYMENT_METADATA_KEY]: lost.id } })
      );
      await sync.applyPayment('fake', gatewayPayment({ id: 'pi_2' }));
      await sync.applyPayment(
        'fake',
        gatewayPayment({
          id: 'pi_3',
          amount: 5,
          metadata: { [PAYMENT_METADATA_KEY]: held.id }
        })
      );

      expect(paid.record).toMatchObject({
        status: 'succeeded',
        canceledAt: null
      });
      expect(types(paid.events)).toEqual(['payment.succeeded']);
      const status = (id: string) =>
        app.tables.Payment.rows.find((row) => row.id === id)!.status;
      expect(status(canceled.id)).toBe('canceled');
      expect(status(held.id)).toBe('processing');
    });

    test('never moves a paid payment back', async () => {
      await payment();
      await sync.applyPayment('fake', gatewayPayment());

      const late = await sync.applyPayment(
        'fake',
        gatewayPayment({ status: 'processing', amountCaptured: 0 })
      );
      const same = await sync.applyPayment('fake', gatewayPayment());

      expect(late.events).toEqual([]);
      expect(late.record).toMatchObject({ status: 'succeeded' });
      expect(same.events).toEqual([]);
      expect(app.tables.PaymentEvent.rows).toHaveLength(1);
    });

    test('holds a payment the gateway took in another currency, telling of it once', async () => {
      const local = await payment({
        providerPaymentId: null,
        amount: 10000,
        currency: 'EUR'
      });
      const paid = gatewayPayment({
        amount: 1,
        currency: 'JPY',
        amountCaptured: 1,
        metadata: { [PAYMENT_METADATA_KEY]: local.id }
      });

      const first = await sync.applyPayment('fake', paid);
      const again = await sync.applyPayment('fake', paid);

      expect(first.record).toMatchObject({
        id: local.id,
        providerPaymentId: 'pi_1',
        status: 'processing',
        amountCaptured: 0,
        failureCode: AMOUNT_MISMATCH,
        failureMessage: 'The gateway reports 1 JPY instead of 10000 EUR'
      });
      expect(first.record!.paidAt ?? null).toBeNull();
      expect(types(first.events)).toEqual(['payment.amountMismatch']);
      expect(again.events).toEqual([]);
      expect(again.record).toMatchObject({ status: 'processing' });
      expect(app.tables.PaymentTransaction.rows).toHaveLength(0);
    });

    test('holds a payment of another amount, or with more captured than it', async () => {
      await payment({ status: 'authorized' });
      await payment({ providerPaymentId: 'pi_2' });

      const captured = await sync.applyPayment(
        'fake',
        gatewayPayment({ amountCaptured: 1200 })
      );
      const other = await sync.applyPayment(
        'fake',
        gatewayPayment({ id: 'pi_2', status: 'authorized', amount: 900 })
      );

      expect(captured.record).toMatchObject({
        status: 'authorized',
        failureCode: AMOUNT_MISMATCH,
        failureMessage: 'The gateway captured 1200 USD, above 1000 USD'
      });
      expect(other.record).toMatchObject({
        status: 'processing',
        failureMessage: 'The gateway reports 900 USD instead of 1000 USD'
      });
    });

    test('pays a part captured of the amount, in a currency of another case', async () => {
      await payment({ status: 'authorized', currency: 'usd' });

      const { record, events } = await sync.applyPayment(
        'fake',
        gatewayPayment({ amountCaptured: 600 })
      );

      expect(record).toMatchObject({
        status: 'succeeded',
        amountCaptured: 600,
        failureCode: null
      });
      expect(types(events)).toEqual(['payment.succeeded']);
    });

    test('tells of a held payment once when another call held it first', async () => {
      await payment();
      loseRace('Payment');

      const { events } = await sync.applyPayment(
        'fake',
        gatewayPayment({ currency: 'EUR' })
      );

      expect(events).toEqual([]);
    });

    test('keeps the amounts and the reason of a held payment its gateway cancels', async () => {
      await payment({
        status: 'processing',
        failureCode: AMOUNT_MISMATCH,
        failureMessage: 'The gateway reports 900 USD instead of 1000 USD'
      });

      const { record, events } = await sync.applyPayment(
        'fake',
        gatewayPayment({
          status: 'canceled',
          amount: 900,
          amountCaptured: 0,
          amountRefunded: 50,
          failureCode: 'expired'
        })
      );

      expect(record).toMatchObject({
        status: 'canceled',
        amountCaptured: 0,
        amountRefunded: 0,
        failureCode: AMOUNT_MISMATCH,
        failureMessage: 'The gateway reports 900 USD instead of 1000 USD'
      });
      expect(types(events)).toEqual(['payment.canceled']);
    });

    test('adds the fee of a charge once the gateway knows it', async () => {
      await payment();
      await sync.applyPayment('fake', gatewayPayment({ chargeId: 'ch_1' }));
      expect(app.tables.PaymentTransaction.one()!.fee ?? null).toBeNull();

      await sync.applyPayment(
        'fake',
        gatewayPayment({ chargeId: 'ch_1', fee: 59 })
      );

      expect(app.tables.PaymentTransaction.one()).toMatchObject({ fee: 59 });
    });

    test('records nothing when another call moved the payment first', async () => {
      await payment();
      loseRace('Payment');

      const { record, events } = await sync.applyPayment(
        'fake',
        gatewayPayment()
      );

      expect(events).toEqual([]);
      expect(record).toMatchObject({ status: 'pending' });
      expect(app.tables.PaymentTransaction.rows).toHaveLength(0);
    });

    test('uses the record another call created first', async () => {
      await customer();
      const create = app.tables.Payment.create;
      app.tables.Payment.create = jest.fn(async (args) => {
        app.tables.Payment.create = create;
        await create(args);
        throw conflict();
      });

      const { record } = await sync.applyPayment(
        'fake',
        gatewayPayment({ customerId: 'cus_1' })
      );

      expect(record).toMatchObject({ status: 'succeeded' });
      expect(app.tables.Payment.rows).toHaveLength(1);

      app.tables.Payment.failures.create = new Error('down');
      await expect(
        sync.applyPayment(
          'fake',
          gatewayPayment({ id: 'pi_2', customerId: 'cus_1' })
        )
      ).rejects.toThrow();
    });

    test('keeps a failed attempt without a charge out of the ledger', async () => {
      await payment();

      const { record, events } = await sync.applyPayment(
        'fake',
        gatewayPayment({
          status: 'failed',
          amountCaptured: 0,
          failureCode: 'card_declined'
        })
      );

      expect(record).toMatchObject({
        status: 'failed',
        failureCode: 'card_declined'
      });
      expect(types(events)).toEqual(['payment.failed']);
      expect(app.tables.PaymentTransaction.rows).toHaveLength(0);
    });

    test('moves a payment without an event of its own silently', async () => {
      await payment();

      const { record, events } = await sync.applyPayment(
        'fake',
        gatewayPayment({ status: 'processing', amountCaptured: 0 })
      );

      expect(record).toMatchObject({ status: 'processing' });
      expect(events).toEqual([]);
    });

    test('names a payment method it does not know only by a saved one', async () => {
      await customer();
      const guest = await payment({ providerPaymentId: 'pi_guest' });

      const { record } = await sync.applyPayment(
        'fake',
        gatewayPayment({
          id: 'pi_guest',
          paymentMethodId: 'pm_guest',
          paymentMethod: gatewayMethod({ id: 'pm_guest' })
        })
      );

      expect(record!.id).toBe(guest.id);
      expect(record!.paymentMethodId ?? null).toBeNull();
      expect(app.tables.PaymentMethod.rows).toHaveLength(0);
    });
  });

  describe('acceptPayment', () => {
    /** A record of `pi_1` held for an amount mismatch. */
    const held = async (data: Record<string, unknown>) =>
      (await payment({
        failureCode: AMOUNT_MISMATCH,
        ...data
      })) as PaymentRecord;

    test('pays a held payment at the amount and currency of its gateway', async () => {
      const local = await held({
        status: 'processing',
        amount: 10000,
        currency: 'EUR',
        failureMessage: 'The gateway reports 1200 USD instead of 10000 EUR'
      });
      const paid = gatewayPayment({
        amount: 1200,
        currency: 'usd',
        amountCaptured: 1200,
        chargeId: 'ch_1'
      });

      const { record, events } = await sync.acceptPayment(local, paid);
      const again = await sync.acceptPayment(local, paid);

      expect(record).toMatchObject({
        status: 'succeeded',
        amount: 1200,
        currency: 'USD',
        amountCaptured: 1200,
        failureCode: null,
        failureMessage: null,
        paidAt: expect.any(Date)
      });
      expect(types(events)).toEqual(['payment.succeeded']);
      expect(app.tables.PaymentTransaction.one()).toMatchObject({
        type: 'charge',
        amount: 1200,
        currency: 'USD'
      });
      expect(again).toMatchObject({
        record: { id: local.id, status: 'succeeded' },
        events: []
      });
    });

    test('pays a payment its gateway captured beyond its amount', async () => {
      const local = await held({ status: 'authorized' });

      const { record, events } = await sync.acceptPayment(
        local,
        gatewayPayment({ amountCaptured: 1200 })
      );

      expect(record).toMatchObject({
        status: 'succeeded',
        amount: 1200,
        amountCaptured: 1200
      });
      expect(types(events)).toEqual(['payment.succeeded']);
    });
  });

  describe('applyRefund', () => {
    test('counts in the refunded amount only the refunds in the currency of the payment', async () => {
      await payment({
        status: 'processing',
        currency: 'EUR',
        failureCode: AMOUNT_MISMATCH
      });

      await sync.applyRefund('fake', gatewayRefund({ currency: 'JPY' }));
      expect(app.tables.Payment.one()).toMatchObject({ amountRefunded: 0 });

      await sync.applyRefund(
        'fake',
        gatewayRefund({ id: 're_2', currency: 'eur', amount: 100 })
      );
      expect(app.tables.Payment.one()).toMatchObject({ amountRefunded: 100 });
    });

    test('ignores the refund of an unknown payment', async () => {
      await expect(sync.applyRefund('fake', gatewayRefund())).resolves.toEqual({
        record: null,
        events: []
      });
    });

    test('follows a refund from pending to its outcome, once', async () => {
      await payment({ status: 'succeeded', amountCaptured: 1000 });

      const pending = await sync.applyRefund(
        'fake',
        gatewayRefund({ status: 'pending' })
      );
      const succeeded = await sync.applyRefund('fake', gatewayRefund());
      const again = await sync.applyRefund('fake', gatewayRefund());
      const failed = await sync.applyRefund(
        'fake',
        gatewayRefund({
          id: 're_2',
          status: 'failed',
          failureReason: 'expired_card'
        })
      );

      expect(pending.events).toEqual([]);
      expect(types(succeeded.events)).toEqual(['refund.succeeded']);
      expect(again).toMatchObject({
        record: { id: succeeded.record!.id },
        events: []
      });
      expect(types(failed.events)).toEqual(['refund.failed']);
      expect(failed.record).toMatchObject({ failureReason: 'expired_card' });
      expect(app.tables.Payment.one()).toMatchObject({ amountRefunded: 400 });
    });

    test('uses the ledger entry another call wrote first', async () => {
      await payment({ status: 'succeeded' });
      const create = app.tables.PaymentTransaction.create;
      app.tables.PaymentTransaction.create = jest.fn(async (args) => {
        app.tables.PaymentTransaction.create = create;
        await create(args);
        throw conflict();
      });

      const { record, events } = await sync.applyRefund(
        'fake',
        gatewayRefund()
      );

      expect(record).toMatchObject({ status: 'succeeded', amount: 400 });
      expect(events).toEqual([]);

      app.tables.PaymentTransaction.failures.create = new Error('down');
      await expect(
        sync.applyRefund('fake', gatewayRefund({ id: 're_2' }))
      ).rejects.toThrow();
    });

    test('applies a refund again when its transaction lost a race, as on PostgreSQL', async () => {
      await payment({ status: 'succeeded', amountCaptured: 1000 });
      const table = app.tables.PaymentTransaction;
      const findFirst = table.findFirst;
      let reads = 0;
      // PostgreSQL fails the whole transaction once a write violated a unique constraint, the read after it too
      table.findFirst = async (args) => {
        if (++reads === 2) {
          throw prismaError('P2010', 'current transaction is aborted');
        }
        return findFirst(args);
      };
      table.failures.create = conflict();

      const { record, events } = await sync.applyRefund(
        'fake',
        gatewayRefund()
      );

      expect(record).toMatchObject({ status: 'succeeded', amount: 400 });
      expect(types(events)).toEqual(['refund.succeeded']);
      expect(table.rows.filter((row) => row.type === 'refund')).toHaveLength(1);
    });
  });

  describe('applyDispute', () => {
    const dispute = (status: 'pending' | 'won' | 'lost') => ({
      id: 'dp_1',
      paymentId: 'pi_1',
      status,
      amount: 1000,
      currency: 'USD'
    });

    test('ignores the dispute of an unknown payment', async () => {
      await expect(
        sync.applyDispute('fake', dispute('pending'))
      ).resolves.toEqual({ record: null, events: [] });
    });

    test('marks the payment as disputed until the dispute is won', async () => {
      await payment({ status: 'succeeded' });

      const opened = await sync.applyDispute('fake', dispute('pending'));
      const repeated = await sync.applyDispute('fake', dispute('pending'));
      expect(types(opened.events)).toEqual(['dispute.opened']);
      expect(repeated.events).toEqual([]);
      expect(app.tables.Payment.one()).toMatchObject({ disputed: true });

      const won = await sync.applyDispute('fake', dispute('won'));
      expect(types(won.events)).toEqual(['dispute.closed']);
      expect(app.tables.Payment.one()).toMatchObject({ disputed: false });
    });
  });

  describe('applyPaymentMethod', () => {
    test('ignores a method of no known customer and an unknown detached one', async () => {
      await expect(
        sync.applyPaymentMethod('fake', gatewayMethod())
      ).resolves.toEqual({ record: null, events: [] });
      await expect(
        sync.applyPaymentMethod(
          'fake',
          gatewayMethod({ customerId: undefined })
        )
      ).resolves.toEqual({ record: null, events: [] });
      await expect(
        sync.applyPaymentMethod('fake', gatewayMethod(), true)
      ).resolves.toEqual({ record: null, events: [] });
    });

    test('saves the first method as the default one, and updates its details', async () => {
      await customer();

      const first = await sync.applyPaymentMethod('fake', gatewayMethod());
      const second = await sync.applyPaymentMethod(
        'fake',
        gatewayMethod({ id: 'pm_2', last4: '0005' })
      );
      const renewed = await sync.applyPaymentMethod(
        'fake',
        gatewayMethod({ expMonth: 12, expYear: 2031 })
      );
      const unchanged = await sync.applyPaymentMethod(
        'fake',
        gatewayMethod({ expMonth: 12, expYear: 2031 })
      );

      expect(first.record).toMatchObject({ isDefault: true, userId: '1' });
      expect(second.record).toMatchObject({ isDefault: false });
      expect(renewed).toMatchObject({
        record: { id: first.record!.id, expYear: 2031 },
        events: []
      });
      expect(unchanged.events).toEqual([]);
      expect(app.tables.PaymentCustomer.one()).toMatchObject({
        defaultPaymentMethodId: first.record!.id
      });
    });

    test('uses the method another call saved first', async () => {
      await customer();
      const create = app.tables.PaymentMethod.create;
      app.tables.PaymentMethod.create = jest.fn(async (args) => {
        app.tables.PaymentMethod.create = create;
        await create(args);
        throw conflict();
      });

      const { record, events } = await sync.applyPaymentMethod(
        'fake',
        gatewayMethod()
      );

      expect(record).toMatchObject({ last4: '4242' });
      expect(events).toEqual([]);

      app.tables.PaymentMethod.failures.create = new Error('down');
      await expect(
        sync.applyPaymentMethod('fake', gatewayMethod({ id: 'pm_2' }))
      ).rejects.toThrow();
    });
  });

  describe('applySubscription', () => {
    test('ignores a subscription of no known customer', async () => {
      await expect(
        sync.applySubscription('fake', gatewaySubscription())
      ).resolves.toEqual({ record: null, events: [] });
    });

    test('records a subscription the gateway started for a known customer', async () => {
      await customer();
      const plan = await row('PaymentPlan', {
        provider: 'fake',
        providerPriceId: 'price_pro',
        key: 'pro',
        amount: 1000,
        currency: 'USD',
        interval: 'month'
      });

      const waiting = await sync.applySubscription(
        'fake',
        gatewaySubscription({ id: 'sub_2', status: 'incomplete' })
      );
      const started = await sync.applySubscription(
        'fake',
        gatewaySubscription()
      );
      const unchanged = await sync.applySubscription(
        'fake',
        gatewaySubscription()
      );
      const updated = await sync.applySubscription(
        'fake',
        gatewaySubscription({ quantity: 3 })
      );

      expect(waiting.events).toEqual([]);
      expect(started.record).toMatchObject({
        status: 'active',
        userId: '1',
        planId: plan.id,
        planKey: 'pro'
      });
      expect(types(started.events)).toEqual(['subscription.created']);
      expect(unchanged.events).toEqual([]);
      expect(types(updated.events)).toEqual(['subscription.updated']);
    });

    test('finds the record the metadata names, and never changes a canceled one', async () => {
      const { id: customerId } = await customer();
      const local = await row('PaymentSubscription', {
        provider: 'fake',
        status: 'incomplete',
        customerId,
        userId: '1',
        providerPriceId: 'price_pro',
        planKey: 'pro'
      });

      const started = await sync.applySubscription(
        'fake',
        gatewaySubscription({
          metadata: { [SUBSCRIPTION_METADATA_KEY]: local.id }
        })
      );
      const canceled = await sync.applySubscription(
        'fake',
        gatewaySubscription({ status: 'canceled', endedAt: new Date() })
      );
      const late = await sync.applySubscription(
        'fake',
        gatewaySubscription({ status: 'active' })
      );

      expect(started.record).toMatchObject({
        id: local.id,
        providerSubscriptionId: 'sub_1',
        planKey: 'pro'
      });
      expect(types(canceled.events)).toEqual(['subscription.canceled']);
      expect(late).toMatchObject({
        record: { status: 'canceled' },
        events: []
      });
    });

    test('starts a subscription closed here before its gateway ever answered', async () => {
      const { id: customerId } = await customer();
      const local = await row('PaymentSubscription', {
        provider: 'fake',
        status: 'canceled',
        customerId,
        userId: '1',
        providerPriceId: 'price_pro',
        planKey: 'pro',
        endedAt: new Date()
      });

      const { record, events } = await sync.applySubscription(
        'fake',
        gatewaySubscription({
          metadata: { [SUBSCRIPTION_METADATA_KEY]: local.id }
        })
      );

      expect(record).toMatchObject({
        id: local.id,
        status: 'active',
        endedAt: null
      });
      expect(types(events)).toEqual(['subscription.created']);
    });

    test('records nothing when another call changed the subscription first', async () => {
      await customer();
      await sync.applySubscription('fake', gatewaySubscription());
      loseRace('PaymentSubscription');

      const { record, events } = await sync.applySubscription(
        'fake',
        gatewaySubscription({ status: 'pastDue' })
      );

      expect(events).toEqual([]);
      expect(record).toMatchObject({ status: 'active' });
    });

    test('uses the record another call created first', async () => {
      await customer();
      const create = app.tables.PaymentSubscription.create;
      app.tables.PaymentSubscription.create = jest.fn(async (args) => {
        app.tables.PaymentSubscription.create = create;
        await create(args);
        throw conflict();
      });

      const { record } = await sync.applySubscription(
        'fake',
        gatewaySubscription()
      );
      expect(record).toMatchObject({ status: 'active' });
      expect(app.tables.PaymentSubscription.rows).toHaveLength(1);

      // The record is gone again, i.e. rolled back by the other call
      app.tables.PaymentSubscription.failures.create = conflict();
      await expect(
        sync.applySubscription('fake', gatewaySubscription({ id: 'sub_2' }))
      ).resolves.toEqual({ record: null, events: [] });

      app.tables.PaymentSubscription.failures.create = new Error('down');
      await expect(
        sync.applySubscription('fake', gatewaySubscription({ id: 'sub_3' }))
      ).rejects.toThrow();
    });
  });

  describe('applyInvoice', () => {
    test('ignores an invoice of no known customer', async () => {
      await expect(
        sync.applyInvoice('fake', gatewayInvoice())
      ).resolves.toEqual({ record: null, events: [] });
    });

    test('follows an invoice through its failed attempts to its payment', async () => {
      const { id: customerId } = await customer();
      const subscription = await row('PaymentSubscription', {
        provider: 'fake',
        providerSubscriptionId: 'sub_1',
        status: 'active',
        customerId,
        providerPriceId: 'price_pro'
      });
      const local = await payment({ status: 'failed' });
      const invoice = {
        subscriptionId: 'sub_1',
        paymentId: 'pi_1',
        number: 'INV-1'
      };

      const open = await sync.applyInvoice('fake', gatewayInvoice(invoice));
      const failed = await sync.applyInvoice(
        'fake',
        gatewayInvoice({
          ...invoice,
          attemptCount: 1,
          nextAttemptAt: new Date('2026-12-08T00:00:00.000Z')
        })
      );
      const same = await sync.applyInvoice(
        'fake',
        gatewayInvoice({
          ...invoice,
          attemptCount: 1,
          nextAttemptAt: new Date('2026-12-08T00:00:00.000Z')
        })
      );
      const paid = await sync.applyInvoice(
        'fake',
        gatewayInvoice({
          ...invoice,
          status: 'paid',
          amountPaid: 1000,
          attemptCount: 2
        })
      );
      const voided = await sync.applyInvoice(
        'fake',
        gatewayInvoice({ id: 'in_2', status: 'void' })
      );

      expect(open.events).toEqual([]);
      expect(open.record).toMatchObject({
        subscriptionId: subscription.id,
        paymentId: local.id,
        userId: '1',
        number: 'INV-1'
      });
      expect(types(failed.events)).toEqual(['invoice.paymentFailed']);
      expect(same.events).toEqual([]);
      expect(types(paid.events)).toEqual(['invoice.paid']);
      expect(
        app.tables.PaymentInvoice.one({ id: open.record!.id })
      ).toMatchObject({
        status: 'paid',
        paidAt: expect.any(Date),
        amountPaid: 1000
      });
      expect(voided.events).toEqual([]);
      expect(app.tables.Payment.one()).toMatchObject({
        subscriptionId: subscription.id
      });
    });

    test('records nothing when another call changed the invoice first', async () => {
      await customer();
      await sync.applyInvoice('fake', gatewayInvoice());
      loseRace('PaymentInvoice');

      const { record, events } = await sync.applyInvoice(
        'fake',
        gatewayInvoice({ status: 'paid', amountPaid: 1000 })
      );

      expect(events).toEqual([]);
      expect(record).toMatchObject({ status: 'open' });
    });

    test('uses the record another call created first', async () => {
      await customer();
      const create = app.tables.PaymentInvoice.create;
      app.tables.PaymentInvoice.create = jest.fn(async (args) => {
        app.tables.PaymentInvoice.create = create;
        await create(args);
        throw conflict();
      });

      const { record, events } = await sync.applyInvoice(
        'fake',
        gatewayInvoice({ status: 'paid', amountPaid: 1000 })
      );

      expect(record).toMatchObject({ status: 'paid' });
      expect(events).toEqual([]);

      app.tables.PaymentInvoice.failures.create = new Error('down');
      await expect(
        sync.applyInvoice('fake', gatewayInvoice({ id: 'in_2' }))
      ).rejects.toThrow();
    });
  });

  describe('expireCheckout', () => {
    test('cancels the payment and the subscription waiting for the page', async () => {
      const { id: customerId } = await customer();
      const waiting = await payment({
        providerPaymentId: null,
        providerCheckoutId: 'cs_1'
      });
      const subscription = await row('PaymentSubscription', {
        provider: 'fake',
        status: 'incomplete',
        customerId,
        providerPriceId: 'price_pro'
      });

      const events = await sync.expireCheckout('fake', {
        id: 'cs_1',
        status: 'expired',
        metadata: { [SUBSCRIPTION_METADATA_KEY]: subscription.id }
      });
      const again = await sync.expireCheckout('fake', {
        id: 'cs_1',
        status: 'expired'
      });

      expect(types(events)).toEqual(['payment.canceled']);
      expect(again).toEqual([]);
      expect(app.tables.Payment.one({ id: waiting.id })).toMatchObject({
        status: 'canceled',
        canceledAt: expect.any(Date)
      });
      expect(app.tables.PaymentSubscription.one()).toMatchObject({
        status: 'canceled',
        endedAt: expect.any(Date)
      });
    });

    test('leaves a payment the gateway already created, and an unknown page', async () => {
      await payment({ providerCheckoutId: 'cs_1' });

      await expect(
        sync.expireCheckout('fake', {
          id: 'cs_1',
          status: 'expired'
        })
      ).resolves.toEqual([]);
      await expect(
        sync.expireCheckout('fake', {
          id: 'cs_9',
          status: 'expired'
        })
      ).resolves.toEqual([]);
      expect(app.tables.Payment.one()).toMatchObject({ status: 'pending' });
    });
  });

  describe('with the subscriptions off', () => {
    beforeEach(async () => {
      app = await usePayments({ PAYMENTS_SUBSCRIPTIONS_ENABLED: false });
      sync = new PaymentSync(new PaymentStore());
    });

    test('records the payment of a subscription of the gateway without its subscription and invoice', async () => {
      const { id: customerId } = await customer();
      const payment = gatewayPayment({
        customerId: 'cus_1',
        subscriptionId: 'sub_1',
        invoiceId: 'in_1',
        chargeId: 'ch_1'
      });

      const { record, events } = await sync.applyPayment('fake', payment);
      const again = await sync.applyPayment('fake', {
        ...payment,
        receiptUrl: 'https://pay.test/receipt'
      });

      expect(record).toMatchObject({ status: 'succeeded', customerId });
      expect(record).not.toHaveProperty('subscriptionId');
      expect(types(events)).toEqual(['payment.succeeded']);
      expect(again.record).toMatchObject({
        receiptUrl: 'https://pay.test/receipt'
      });
      expect(again.record).not.toHaveProperty('subscriptionId');
    });

    test('cancels the payment of an expired page, leaving its subscription', async () => {
      const waiting = await payment({
        providerPaymentId: null,
        providerCheckoutId: 'cs_1'
      });

      const events = await sync.expireCheckout('fake', {
        id: 'cs_1',
        status: 'expired',
        metadata: { [SUBSCRIPTION_METADATA_KEY]: 's1' }
      });

      expect(types(events)).toEqual(['payment.canceled']);
      expect(app.tables.Payment.one({ id: waiting.id })).toMatchObject({
        status: 'canceled'
      });
    });
  });
});
