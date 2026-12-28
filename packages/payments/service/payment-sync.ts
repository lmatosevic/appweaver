import { createLogger } from '@appweaver/common';
import {
  GatewayCheckout,
  GatewayDispute,
  GatewayEventData,
  GatewayInvoice,
  GatewayPayment,
  GatewayPaymentMethod,
  GatewayRefund,
  GatewaySubscription,
  PaymentCustomerRecord,
  PaymentEventRecord,
  PaymentEventType,
  PaymentInvoiceRecord,
  PaymentMethodRecord,
  PaymentRecord,
  PaymentStatus,
  PaymentSubscriptionRecord,
  PaymentTransactionRecord,
  SubscriptionStatus,
  TransactionType
} from '../types';
import { paymentsSubscriptionsConfig } from '../config';
import { canTransition } from '../utils/status-util';
import {
  applyTransaction,
  isUniqueViolation,
  PaymentStore
} from './payment-store';

const logger = createLogger('payments');

/** The key of the metadata of a gateway payment naming its payment record. */
export const PAYMENT_METADATA_KEY = 'appweaverPaymentId';

/** The key of the metadata of a gateway subscription naming its subscription record. */
export const SUBSCRIPTION_METADATA_KEY = 'appweaverSubscriptionId';

/** The records an event of the payments is about, by their IDs. */
type EventRefs = Partial<
  Pick<
    PaymentEventRecord,
    | 'userId'
    | 'paymentId'
    | 'transactionId'
    | 'paymentMethodId'
    | 'subscriptionId'
    | 'invoiceId'
  >
>;

/** What applying an object of a gateway changed: its record, and the events to deliver once it is committed. */
export type Applied<T> = {
  record: T | null;
  events: PaymentEventRecord[];
};

const PAYMENT_EVENTS: Partial<Record<PaymentStatus, PaymentEventType>> = {
  succeeded: 'payment.succeeded',
  failed: 'payment.failed',
  requiresAction: 'payment.requiresAction',
  authorized: 'payment.authorized',
  canceled: 'payment.canceled'
};

/** The `failureCode` of a payment held because its gateway took another amount or currency. */
export const AMOUNT_MISMATCH = 'amount_mismatch';

/** The states of a payment in which its gateway holds or took its money. */
const PAID: PaymentStatus[] = ['authorized', 'succeeded'];

/** The states of a subscription that is running, the ones it is announced as created in. */
const STARTED: SubscriptionStatus[] = ['trialing', 'active'];

/**
 * Applies the objects of the gateways to the records, the only place moving their state: the answer of a call to a
 * gateway, a webhook event and the reconciliation all go through it. An object is applied in a transaction with the
 * events telling of the change, and applying it again changes nothing, so the events delivered twice or out of order
 * are harmless. A state moves with a compare-and-set, so of two calls applying the same change only one records it.
 */
export class PaymentSync {
  constructor(private readonly _store: PaymentStore) {}

  /**
   * Applies the object of a webhook event.
   *
   * @param {string} provider - The name of the gateway.
   * @param {GatewayEventData} data - The object of the event.
   * @return {Promise<PaymentEventRecord[]>} The events to deliver.
   */
  public async apply(
    provider: string,
    data: GatewayEventData
  ): Promise<PaymentEventRecord[]> {
    switch (data.kind) {
      case 'payment':
        return (await this.applyPayment(provider, data.payment)).events;
      case 'refund':
        return (await this.applyRefund(provider, data.refund)).events;
      case 'dispute':
        return (await this.applyDispute(provider, data.dispute)).events;
      case 'paymentMethod':
        return (
          await this.applyPaymentMethod(
            provider,
            data.paymentMethod,
            data.detached
          )
        ).events;
      case 'subscription':
        return (
          await this.applySubscription(provider, data.subscription, {
            trialWillEnd: data.trialWillEnd
          })
        ).events;
      case 'invoice':
        return (await this.applyInvoice(provider, data.invoice)).events;
      case 'customer':
        await this._store.customers.updateWhere(
          { provider, providerCustomerId: data.customerId },
          { deletedAtProvider: new Date() }
        );
        return [];
      default:
        return [];
    }
  }

  /**
   * Applies a payment of a gateway to its record: the one with its ID, the one its metadata or the given ID names,
   * or a new one when the payment belongs to a known customer, i.e. the renewal of a subscription.
   *
   * @param {string} provider - The name of the gateway.
   * @param {GatewayPayment} payment - The payment of the gateway.
   * @param {string} [recordId] - The ID of the record of the payment, when the caller knows it.
   * @param {boolean} [accepted] - Pays it without comparing its amount, the one of the record once accepted.
   * @return {Promise<Applied<PaymentRecord>>} The record, `null` for a payment of no known customer, and the events.
   */
  public applyPayment(
    provider: string,
    payment: GatewayPayment,
    recordId?: string,
    accepted: boolean = false
  ): Promise<Applied<PaymentRecord>> {
    return applyTransaction(async () => {
      const events: PaymentEventRecord[] = [];
      const local = await this.findPayment(provider, payment, recordId);
      if (!local) {
        return { record: null, events };
      }
      // Closed here without an answer of the gateway, i.e. by `payments.pendingTtl`, though it took the money
      const from: PaymentStatus =
        local.status === 'canceled' &&
        !local.providerPaymentId &&
        PAID.includes(payment.status)
          ? 'pending'
          : local.status;
      const pays =
        PAID.includes(payment.status) && canTransition(from, payment.status);
      const mismatch =
        pays && !accepted ? amountMismatch(local, payment) : null;
      if (mismatch) {
        return {
          record: await this.holdPayment(local, payment, mismatch, events),
          events
        };
      }

      const paymentMethodId =
        (await this.localMethodId(provider, payment, local)) ??
        local.paymentMethodId;
      const patch: Partial<PaymentRecord> = {
        providerPaymentId: payment.id,
        // The amounts of a payment held for a mismatch may be of another currency, and its reason stays
        ...(local.failureCode === AMOUNT_MISMATCH
          ? {}
          : {
              amountCaptured: payment.amountCaptured,
              amountRefunded: Math.max(
                payment.amountRefunded,
                local.amountRefunded
              ),
              failureCode: payment.failureCode ?? null,
              failureMessage: payment.failureMessage ?? null
            }),
        livemode: payment.livemode,
        paymentMethodId,
        ...(await this.subscriptionRef(provider, payment, local)),
        receiptUrl: payment.receiptUrl ?? local.receiptUrl
      };
      if (payment.invoiceId && paymentsSubscriptionsConfig.ENABLED) {
        await this._store.invoices.updateWhere(
          { provider, providerInvoiceId: payment.invoiceId, paymentId: null },
          { paymentId: local.id }
        );
      }
      const previous = local.status;
      const moves =
        payment.status !== previous && canTransition(from, payment.status);
      if (moves) {
        const now = new Date();
        const moved = await this._store.payments.updateWhere(
          { id: local.id, status: previous },
          {
            ...patch,
            status: payment.status,
            canceledAt: payment.status === 'canceled' ? now : null,
            ...(payment.status === 'succeeded' ? { paidAt: now } : {})
          }
        );
        if (moved === 0) {
          // Another call applied the change first, and recorded its events
          return {
            record: await this._store.payments.findById(local.id),
            events
          };
        }
      } else if (differs(local, patch)) {
        await this._store.payments.update(local.id, patch);
      }

      const record = (await this._store.payments.findById(local.id))!;
      if (moves) {
        await this.recordCharge(record, payment, previous);
        const type = PAYMENT_EVENTS[record.status];
        if (type) {
          events.push(
            await this.event(type, record.provider, {
              userId: record.userId,
              paymentId: record.id,
              subscriptionId: record.subscriptionId
            })
          );
        }
      } else if (payment.fee !== undefined && payment.chargeId) {
        await this._store.transactions.updateWhere(
          { provider, providerTransactionId: payment.chargeId, fee: null },
          { fee: payment.fee }
        );
      }
      return { record, events };
    });
  }

  /**
   * Applies a refund of a gateway to the ledger of its payment and to the refunded amount of the payment.
   *
   * @param {string} provider - The name of the gateway.
   * @param {GatewayRefund} refund - The refund of the gateway.
   * @return {Promise<Applied<PaymentTransactionRecord>>} The ledger entry, `null` for an unknown payment, and the
   * events.
   */
  public applyRefund(
    provider: string,
    refund: GatewayRefund
  ): Promise<Applied<PaymentTransactionRecord>> {
    return applyTransaction(async () => {
      const events: PaymentEventRecord[] = [];
      const payment = await this._store.payments.find({
        provider,
        providerPaymentId: refund.paymentId
      });
      if (!payment) {
        return { record: null, events };
      }
      const { record, changed } = await this.recordTransaction(payment, {
        type: 'refund',
        providerTransactionId: refund.id,
        status: refund.status,
        amount: refund.amount,
        currency: refund.currency,
        reason: refund.reason ?? null,
        failureReason: refund.failureReason ?? null
      });
      if (changed) {
        const refunds = await this._store.transactions.list({
          paymentId: payment.id,
          type: 'refund',
          status: 'succeeded'
        });
        // A payment held for a mismatch may be refunded in the currency its gateway took, not the one of the record
        const currency = payment.currency.toUpperCase();
        await this._store.payments.update(payment.id, {
          amountRefunded: refunds
            .filter((entry) => entry.currency.toUpperCase() === currency)
            .reduce((sum, entry) => sum + entry.amount, 0)
        });
        const type =
          record.status === 'succeeded'
            ? 'refund.succeeded'
            : record.status === 'failed'
              ? 'refund.failed'
              : undefined;
        if (type) {
          events.push(
            await this.event(type, provider, {
              userId: payment.userId,
              paymentId: payment.id,
              transactionId: record.id
            })
          );
        }
      }
      return { record, events };
    });
  }

  /**
   * Applies a dispute of a gateway to the ledger of its payment, and marks the payment as disputed while it is open
   * or lost.
   *
   * @param {string} provider - The name of the gateway.
   * @param {GatewayDispute} dispute - The dispute of the gateway.
   * @return {Promise<Applied<PaymentTransactionRecord>>} The ledger entry, `null` for an unknown payment, and the
   * events.
   */
  public applyDispute(
    provider: string,
    dispute: GatewayDispute
  ): Promise<Applied<PaymentTransactionRecord>> {
    return applyTransaction(async () => {
      const events: PaymentEventRecord[] = [];
      const payment = await this._store.payments.find({
        provider,
        providerPaymentId: dispute.paymentId
      });
      if (!payment) {
        return { record: null, events };
      }
      const { record, changed, created } = await this.recordTransaction(
        payment,
        {
          type: 'dispute',
          providerTransactionId: dispute.id,
          status: dispute.status,
          amount: dispute.amount,
          currency: dispute.currency,
          reason: dispute.reason ?? null
        }
      );
      if (changed) {
        await this._store.payments.update(payment.id, {
          disputed: record.status !== 'won'
        });
        const closed = record.status === 'won' || record.status === 'lost';
        const refs = {
          userId: payment.userId,
          paymentId: payment.id,
          transactionId: record.id
        };
        if (created) {
          events.push(await this.event('dispute.opened', provider, refs));
        }
        if (closed) {
          events.push(await this.event('dispute.closed', provider, refs));
        }
      }
      return { record, events };
    });
  }

  /**
   * Applies a payment method of a gateway: saves it to the customer it is attached to, the first one as their
   * default, or removes a detached one.
   *
   * @param {string} provider - The name of the gateway.
   * @param {GatewayPaymentMethod} method - The payment method of the gateway.
   * @param {boolean} [detached=false] - Whether the method was removed from its customer.
   * @return {Promise<Applied<PaymentMethodRecord>>} The record, `null` for a method of no known customer, and the
   * events.
   */
  public applyPaymentMethod(
    provider: string,
    method: GatewayPaymentMethod,
    detached: boolean = false
  ): Promise<Applied<PaymentMethodRecord>> {
    return applyTransaction(async () => {
      const events: PaymentEventRecord[] = [];
      const where = { provider, providerPaymentMethodId: method.id };
      const local = await this._store.methods.find(where);
      if (detached) {
        if (!local) {
          return { record: null, events };
        }
        await this._store.methods.deleteWhere({ id: local.id });
        await this._store.customers.updateWhere(
          { id: local.customerId, defaultPaymentMethodId: local.id },
          { defaultPaymentMethodId: null }
        );
        events.push(
          await this.event('paymentMethod.detached', provider, {
            userId: local.userId,
            paymentMethodId: local.id
          })
        );
        return { record: local, events };
      }

      const customer = method.customerId
        ? await this._store.customers.find({
            provider,
            providerCustomerId: method.customerId
          })
        : null;
      if (!customer) {
        return { record: local, events };
      }
      const details = {
        type: method.type,
        brand: method.brand ?? null,
        last4: method.last4 ?? null,
        expMonth: method.expMonth ?? null,
        expYear: method.expYear ?? null,
        fingerprint: method.fingerprint ?? null,
        country: method.country ?? null
      };
      if (local) {
        if (differs(local, details)) {
          await this._store.methods.update(local.id, details);
        }
        return { record: { ...local, ...details }, events };
      }
      let record: PaymentMethodRecord;
      try {
        record = await this._store.methods.create({
          ...where,
          ...details,
          customerId: customer.id,
          userId: customer.userId,
          isDefault: !customer.defaultPaymentMethodId
        });
      } catch (e) {
        if (!isUniqueViolation(e)) {
          throw e;
        }
        return { record: await this._store.methods.find(where), events };
      }
      if (record.isDefault) {
        await this._store.customers.update(customer.id, {
          defaultPaymentMethodId: record.id
        });
      }
      events.push(
        await this.event('paymentMethod.attached', provider, {
          userId: record.userId,
          paymentMethodId: record.id
        })
      );
      return { record, events };
    });
  }

  /**
   * Applies a subscription of a gateway to its record: the one with its ID, the one its metadata or the given ID
   * names, or a new one for a known customer. A canceled subscription never changes again, but one closed here without
   * an answer of the gateway, which started it.
   *
   * @param {string} provider - The name of the gateway.
   * @param {GatewaySubscription} subscription - The subscription of the gateway.
   * @param {Object} [options] - The ID of the record when the caller knows it, and whether the gateway announces
   * the end of the trial.
   * @return {Promise<Applied<PaymentSubscriptionRecord>>} The record, `null` for a subscription of no known
   * customer, and the events.
   */
  public applySubscription(
    provider: string,
    subscription: GatewaySubscription,
    options: { recordId?: string; trialWillEnd?: boolean } = {}
  ): Promise<Applied<PaymentSubscriptionRecord>> {
    return applyTransaction(async () => {
      const events: PaymentEventRecord[] = [];
      const found = await this.findSubscription(
        provider,
        subscription,
        options.recordId
      );
      if (!found) {
        return { record: null, events };
      }
      const { local, created } = found;
      const lost = !local.providerSubscriptionId;
      if (local.status === 'canceled' && !created && !lost) {
        return { record: local, events };
      }

      const plan = await this._store.plans.find({
        provider,
        providerPriceId: subscription.priceId
      });
      const pastDue = subscription.status === 'pastDue';
      const patch: Partial<PaymentSubscriptionRecord> = {
        providerSubscriptionId: subscription.id,
        status: subscription.status,
        providerPriceId: subscription.priceId,
        planId: plan?.id ?? null,
        planKey: plan?.key ?? local.planKey,
        quantity: subscription.quantity,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
        livemode: subscription.livemode,
        currentPeriodStart: subscription.currentPeriodStart ?? null,
        currentPeriodEnd: subscription.currentPeriodEnd ?? null,
        trialEnd: subscription.trialEnd ?? null,
        canceledAt: subscription.canceledAt ?? null,
        endedAt: subscription.endedAt ?? null,
        pastDueAt: pastDue ? (local.pastDueAt ?? new Date()) : null
      };
      const previous = local.status;
      const changed = differs(local, patch);
      if (changed) {
        const moved = await this._store.subscriptions.updateWhere(
          { id: local.id, status: previous },
          patch
        );
        if (moved === 0) {
          return {
            record: await this._store.subscriptions.findById(local.id),
            events
          };
        }
      }
      const record = { ...local, ...patch };
      const refs = { userId: record.userId, subscriptionId: record.id };
      const started =
        STARTED.includes(record.status) &&
        (created || lost || previous === 'incomplete');
      if (started) {
        events.push(await this.event('subscription.created', provider, refs));
      } else if (record.status !== previous && record.status === 'canceled') {
        events.push(await this.event('subscription.canceled', provider, refs));
      } else if (record.status !== previous && pastDue) {
        events.push(await this.event('subscription.pastDue', provider, refs));
      } else if (changed && !created) {
        events.push(await this.event('subscription.updated', provider, refs));
      }
      if (options.trialWillEnd) {
        events.push(
          await this.event('subscription.trialWillEnd', provider, refs)
        );
      }
      return { record, events };
    });
  }

  /**
   * Applies an invoice of a gateway to its record, linked to its subscription and to the payment collecting it.
   *
   * @param {string} provider - The name of the gateway.
   * @param {GatewayInvoice} invoice - The invoice of the gateway.
   * @return {Promise<Applied<PaymentInvoiceRecord>>} The record, `null` for an invoice of no known customer, and
   * the events.
   */
  public applyInvoice(
    provider: string,
    invoice: GatewayInvoice
  ): Promise<Applied<PaymentInvoiceRecord>> {
    return applyTransaction(async () => {
      const events: PaymentEventRecord[] = [];
      const where = { provider, providerInvoiceId: invoice.id };
      const customer = await this._store.customers.find({
        provider,
        providerCustomerId: invoice.customerId
      });
      if (!customer) {
        return { record: null, events };
      }
      const subscription = invoice.subscriptionId
        ? await this._store.subscriptions.find({
            provider,
            providerSubscriptionId: invoice.subscriptionId
          })
        : null;
      const payment = invoice.paymentId
        ? await this._store.payments.find({
            provider,
            providerPaymentId: invoice.paymentId
          })
        : null;
      if (payment && subscription && !payment.subscriptionId) {
        await this._store.payments.update(payment.id, {
          subscriptionId: subscription.id
        });
      }

      let local = await this._store.invoices.find(where);
      const paid = invoice.status === 'paid';
      const patch: Partial<PaymentInvoiceRecord> = {
        status: invoice.status,
        subscriptionId: subscription?.id ?? local?.subscriptionId ?? null,
        paymentId: payment?.id ?? local?.paymentId ?? null,
        number: invoice.number ?? null,
        amountDue: invoice.amountDue,
        amountPaid: invoice.amountPaid,
        currency: invoice.currency,
        attemptCount: invoice.attemptCount,
        periodStart: invoice.periodStart ?? null,
        periodEnd: invoice.periodEnd ?? null,
        nextAttemptAt: invoice.nextAttemptAt ?? null,
        hostedUrl: invoice.hostedUrl ?? null,
        pdfUrl: invoice.pdfUrl ?? null
      };
      const before = local;
      if (!local) {
        try {
          local = await this._store.invoices.create({
            ...where,
            ...patch,
            customerId: customer.id,
            userId: customer.userId,
            paidAt: paid ? new Date() : null
          });
        } catch (e) {
          if (!isUniqueViolation(e)) {
            throw e;
          }
          return { record: await this._store.invoices.find(where), events };
        }
      } else if (differs(local, patch)) {
        const moved = await this._store.invoices.updateWhere(
          { id: local.id, status: local.status },
          { ...patch, ...(paid && !local.paidAt ? { paidAt: new Date() } : {}) }
        );
        if (moved === 0) {
          return { record: await this._store.invoices.find(where), events };
        }
        local = { ...local, ...patch };
      }

      const refs = {
        userId: local.userId,
        invoiceId: local.id,
        subscriptionId: local.subscriptionId,
        paymentId: local.paymentId
      };
      if (paid && before?.status !== 'paid') {
        events.push(await this.event('invoice.paid', provider, refs));
      } else if (
        invoice.status === 'open' &&
        invoice.attemptCount > (before?.attemptCount ?? 0)
      ) {
        events.push(await this.event('invoice.paymentFailed', provider, refs));
      }
      return { record: local, events };
    });
  }

  /**
   * Applies a hosted checkout that expired unpaid: cancels the payment or the subscription waiting for it.
   *
   * @param {string} provider - The name of the gateway.
   * @param {GatewayCheckout} checkout - The expired checkout of the gateway.
   * @return {Promise<PaymentEventRecord[]>} The events to deliver.
   */
  public expireCheckout(
    provider: string,
    checkout: GatewayCheckout
  ): Promise<PaymentEventRecord[]> {
    return applyTransaction(async () => {
      const events: PaymentEventRecord[] = [];
      const payment = await this._store.payments.find({
        provider,
        providerCheckoutId: checkout.id
      });
      if (payment && !payment.providerPaymentId) {
        const moved = await this._store.payments.updateWhere(
          { id: payment.id, status: 'pending' },
          { status: 'canceled', canceledAt: new Date() }
        );
        if (moved) {
          events.push(
            await this.event('payment.canceled', provider, {
              userId: payment.userId,
              paymentId: payment.id
            })
          );
        }
      }
      const subscriptionId = checkout.metadata?.[SUBSCRIPTION_METADATA_KEY];
      if (subscriptionId && paymentsSubscriptionsConfig.ENABLED) {
        await this._store.subscriptions.updateWhere(
          {
            id: subscriptionId,
            provider,
            status: 'incomplete',
            providerSubscriptionId: null
          },
          { status: 'canceled', canceledAt: new Date(), endedAt: new Date() }
        );
      }
      return events;
    });
  }

  /**
   * Records an event of the payments, delivered to the handlers once the transaction writing it commits.
   *
   * @param {PaymentEventType} type - The type of the event.
   * @param {string} provider - The name of the gateway of its records.
   * @param {EventRefs} refs - The records the event is about.
   * @return {Promise<PaymentEventRecord>} The stored event.
   */
  public event(
    type: PaymentEventType,
    provider: string,
    refs: EventRefs
  ): Promise<PaymentEventRecord> {
    return this._store.events.create({ type, provider, ...refs });
  }

  /**
   * Accepts a payment held for a mismatch at what its gateway took: the record takes the amount and the currency of
   * the payment of the gateway, then moves on to its state with the events of it, i.e. `payment.succeeded`.
   *
   * @param {PaymentRecord} local - The held payment.
   * @param {GatewayPayment} payment - Its payment, read from the gateway.
   * @return {Promise<Applied<PaymentRecord>>} The record and the events, none when another call changed it first.
   */
  public acceptPayment(
    local: PaymentRecord,
    payment: GatewayPayment
  ): Promise<Applied<PaymentRecord>> {
    return applyTransaction(async () => {
      const accepted = await this._store.payments.updateWhere(
        { id: local.id, status: local.status, failureCode: AMOUNT_MISMATCH },
        {
          amount: Math.max(payment.amount, payment.amountCaptured),
          currency: payment.currency.toUpperCase(),
          failureCode: null,
          failureMessage: null
        }
      );
      if (!accepted) {
        return {
          record: await this._store.payments.findById(local.id),
          events: []
        };
      }
      logger.info(
        {
          gateway: local.provider,
          payment: local.id,
          amount: payment.amount,
          currency: payment.currency
        },
        'Held payment accepted at the amount of its gateway'
      );
      return this.applyPayment(local.provider, payment, local.id, true);
    });
  }

  /**
   * Keeps a payment its gateway authorized or took with another amount or currency from being paid: it waits in
   * `processing`, with the reason in its `failureMessage`, and a `payment.amountMismatch` event tells of it once.
   *
   * @internal
   */
  private async holdPayment(
    local: PaymentRecord,
    payment: GatewayPayment,
    reason: string,
    events: PaymentEventRecord[]
  ): Promise<PaymentRecord> {
    if (local.failureCode === AMOUNT_MISMATCH) {
      return local;
    }
    const held = await this._store.payments.updateWhere(
      { id: local.id, status: local.status, failureCode: local.failureCode },
      {
        providerPaymentId: payment.id,
        livemode: payment.livemode,
        // A canceled one is held only when it was closed here without an answer of its gateway
        status:
          local.status === 'canceled' ||
          canTransition(local.status, 'processing')
            ? 'processing'
            : local.status,
        canceledAt: null,
        failureCode: AMOUNT_MISMATCH,
        failureMessage: reason
      }
    );
    if (held) {
      logger.warn(
        { gateway: local.provider, payment: local.id, reason },
        'Payment held: its gateway took another amount or currency'
      );
      events.push(
        await this.event('payment.amountMismatch', local.provider, {
          userId: local.userId,
          paymentId: local.id,
          subscriptionId: local.subscriptionId
        })
      );
    }
    return (await this._store.payments.findById(local.id))!;
  }

  /** @internal */
  private async findPayment(
    provider: string,
    payment: GatewayPayment,
    recordId?: string
  ): Promise<PaymentRecord | null> {
    const local = await this._store.payments.find({
      provider,
      providerPaymentId: payment.id
    });
    if (local) {
      return local;
    }
    // The answer of the gateway may come after its webhook: the record is then found by the ID in the metadata
    const id = recordId ?? payment.metadata[PAYMENT_METADATA_KEY];
    const named = id ? await this._store.payments.findById(id) : null;
    if (named?.provider === provider && !named.providerPaymentId) {
      return named;
    }

    const customer = payment.customerId
      ? await this._store.customers.find({
          provider,
          providerCustomerId: payment.customerId
        })
      : null;
    if (!customer) {
      logger.debug(
        { gateway: provider, payment: payment.id },
        'Payment of no known customer ignored'
      );
      return null;
    }
    try {
      return await this._store.payments.create({
        provider,
        providerPaymentId: payment.id,
        status: 'pending',
        amount: payment.amount,
        currency: payment.currency,
        livemode: payment.livemode,
        userId: customer.userId,
        customerId: customer.id,
        ...(await this.subscriptionRef(provider, payment)),
        metadata: payment.metadata
      });
    } catch (e) {
      if (!isUniqueViolation(e)) {
        throw e;
      }
      return this._store.payments.find({
        provider,
        providerPaymentId: payment.id
      });
    }
  }

  /**
   * The subscription a payment of a gateway belongs to, as the column of its record: the one the record has, or the
   * record of the subscription of the gateway. Nothing with the subscriptions off, when the column does not exist.
   *
   * @internal
   */
  private async subscriptionRef(
    provider: string,
    payment: GatewayPayment,
    local?: PaymentRecord
  ): Promise<Pick<Partial<PaymentRecord>, 'subscriptionId'>> {
    if (!paymentsSubscriptionsConfig.ENABLED) {
      return {};
    }
    if (local?.subscriptionId) {
      return { subscriptionId: local.subscriptionId };
    }
    const subscription = payment.subscriptionId
      ? await this._store.subscriptions.find({
          provider,
          providerSubscriptionId: payment.subscriptionId
        })
      : null;
    return { subscriptionId: subscription?.id ?? null };
  }

  /** The ID of the record of the payment method paying, saved from its details when it is not known yet. @internal */
  private async localMethodId(
    provider: string,
    payment: GatewayPayment,
    local: PaymentRecord
  ): Promise<string | null> {
    const providerPaymentMethodId =
      payment.paymentMethod?.id ?? payment.paymentMethodId;
    if (!providerPaymentMethodId) {
      return null;
    }
    const method = await this._store.methods.find({
      provider,
      providerPaymentMethodId
    });
    if (method || !payment.paymentMethod?.customerId || !local.customerId) {
      return method?.id ?? null;
    }
    const saved = await this.applyPaymentMethod(
      provider,
      payment.paymentMethod
    );
    return saved.record?.id ?? null;
  }

  /** @internal */
  private async findSubscription(
    provider: string,
    subscription: GatewaySubscription,
    recordId?: string
  ): Promise<{ local: PaymentSubscriptionRecord; created: boolean } | null> {
    const where = { provider, providerSubscriptionId: subscription.id };
    const local = await this._store.subscriptions.find(where);
    if (local) {
      return { local, created: false };
    }
    const id = recordId ?? subscription.metadata[SUBSCRIPTION_METADATA_KEY];
    const named = id ? await this._store.subscriptions.findById(id) : null;
    if (named?.provider === provider && !named.providerSubscriptionId) {
      return { local: named, created: false };
    }
    const customer = await this._store.customers.find({
      provider,
      providerCustomerId: subscription.customerId
    });
    if (!customer) {
      logger.debug(
        { gateway: provider, subscription: subscription.id },
        'Subscription of no known customer ignored'
      );
      return null;
    }
    try {
      const created = await this._store.subscriptions.create({
        ...where,
        status: 'incomplete',
        userId: customer.userId,
        customerId: customer.id,
        providerPriceId: subscription.priceId,
        quantity: subscription.quantity,
        metadata: subscription.metadata
      });
      return { local: created, created: true };
    } catch (e) {
      if (!isUniqueViolation(e)) {
        throw e;
      }
      const existing = await this._store.subscriptions.find(where);
      return existing ? { local: existing, created: false } : null;
    }
  }

  /** Writes the ledger entry of a payment that moved: its authorization, its charge or its capture. @internal */
  private async recordCharge(
    record: PaymentRecord,
    payment: GatewayPayment,
    previous: PaymentStatus
  ): Promise<void> {
    const reference = payment.chargeId ?? payment.id;
    const entry = {
      providerTransactionId: reference,
      currency: record.currency,
      fee: payment.fee ?? null
    };
    if (record.status === 'authorized') {
      await this.recordTransaction(record, {
        ...entry,
        type: 'authorization',
        status: 'succeeded',
        amount: record.amount
      });
    } else if (record.status === 'succeeded') {
      await this.recordTransaction(record, {
        ...entry,
        type: previous === 'authorized' ? 'capture' : 'charge',
        status: 'succeeded',
        amount: record.amountCaptured
      });
    } else if (record.status === 'failed' && payment.chargeId) {
      await this.recordTransaction(record, {
        ...entry,
        type: 'charge',
        status: 'failed',
        amount: record.amount,
        failureReason: payment.failureMessage ?? payment.failureCode ?? null
      });
    } else if (record.status === 'canceled' && previous === 'authorized') {
      await this._store.transactions.updateWhere(
        { paymentId: record.id, type: 'authorization', status: 'succeeded' },
        { status: 'canceled' }
      );
    }
  }

  /**
   * Writes an entry of the ledger of a payment once, by its type and its ID at the gateway, then only moves its
   * state.
   *
   * @internal
   */
  private async recordTransaction(
    payment: PaymentRecord,
    entry: Partial<PaymentTransactionRecord> & {
      type: TransactionType;
      providerTransactionId: string;
    }
  ): Promise<{
    record: PaymentTransactionRecord;
    changed: boolean;
    created: boolean;
  }> {
    const where = {
      provider: payment.provider,
      type: entry.type,
      providerTransactionId: entry.providerTransactionId
    };
    let existing = await this._store.transactions.find(where);
    if (!existing) {
      try {
        const record = await this._store.transactions.create({
          ...entry,
          provider: payment.provider,
          paymentId: payment.id,
          userId: payment.userId,
          occurredAt: new Date()
        } as Partial<PaymentTransactionRecord>);
        return { record, changed: true, created: true };
      } catch (e) {
        if (!isUniqueViolation(e)) {
          throw e;
        }
        existing = (await this._store.transactions.find(where))!;
      }
    }
    if (existing.status === entry.status || !entry.status) {
      return { record: existing, changed: false, created: false };
    }
    const moved = await this._store.transactions.updateWhere(
      { id: existing.id, status: existing.status },
      { status: entry.status, failureReason: entry.failureReason ?? null }
    );
    return {
      record: { ...existing, status: entry.status },
      changed: moved > 0,
      created: false
    };
  }
}

/**
 * Tells how a payment of a gateway differs from what its record asked for: another currency, another amount (a part
 * of it may be captured), or more captured than it.
 */
function amountMismatch(
  local: PaymentRecord,
  payment: GatewayPayment
): string | null {
  const expected = `${local.amount} ${local.currency.toUpperCase()}`;
  if (payment.currency.toUpperCase() !== local.currency.toUpperCase()) {
    return `The gateway reports ${payment.amount} ${payment.currency.toUpperCase()} instead of ${expected}`;
  }
  if (payment.amount !== local.amount) {
    return `The gateway reports ${payment.amount} ${local.currency.toUpperCase()} instead of ${expected}`;
  }
  if (payment.amountCaptured > local.amount) {
    return `The gateway captured ${payment.amountCaptured} ${local.currency.toUpperCase()}, above ${expected}`;
  }
  return null;
}

/** Tells whether a patch changes a field of a record. */
function differs<T extends object>(record: T, patch: Partial<T>): boolean {
  return Object.entries(patch).some(([key, value]) => {
    const current = (record as Record<string, unknown>)[key];
    if (current instanceof Date || value instanceof Date) {
      return (
        (current as Date | null)?.valueOf() !==
        (value as Date | null)?.valueOf()
      );
    }
    return (current ?? null) !== (value ?? null);
  });
}
