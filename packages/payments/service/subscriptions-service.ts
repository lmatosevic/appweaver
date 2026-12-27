import {
  appConfig,
  createLogger,
  ErrorCode,
  isAppweaverError,
  PaymentError
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { paymentsConfig, paymentsSubscriptionsConfig } from '../config';
import { gatewayRegistry } from '../gateway/gateway-registry';
import {
  GatewaySubscription,
  PaymentInvoiceRecord,
  PaymentMetadata,
  PaymentNextAction,
  PaymentPlanRecord,
  PaymentSubscriptionRecord
} from '../types';
import {
  ACTIVE_SUBSCRIPTION_STATUSES,
  isResendable
} from '../utils/status-util';
import { PaymentEvents } from './payment-events';
import { isUniqueViolation, PaymentStore } from './payment-store';
import { PaymentSync, SUBSCRIPTION_METADATA_KEY } from './payment-sync';
import { PaymentCustomerInput, PaymentsService } from './payments-service';

const logger = createLogger('payments');

export type SubscribeInput = PaymentCustomerInput & {
  /** The key of the plan */
  plan: string;
  quantity?: number;
  /** The days of the trial. Default: the ones of the plan. */
  trialDays?: number;
  /** The ID of a saved payment method to charge. Default: the default one of the customer. */
  paymentMethodId?: string;
  /** A key of the caller, i.e. of a form: a second call with it never creates a second subscription. */
  idempotencyKey?: string;
  metadata?: PaymentMetadata;
};

export type SubscriptionCheckoutInput = Omit<
  SubscribeInput,
  'paymentMethodId'
> & {
  /** Where the customer lands once they subscribed. Default: `payments.successUrl`. */
  successUrl?: string;
  /** Where the customer lands when leaving the page. Default: `payments.cancelUrl`. */
  cancelUrl?: string;
};

/** A subscription with what its client does next: nothing, confirm its first payment, or follow a redirect. */
export type SubscriptionResult = {
  subscription: PaymentSubscriptionRecord;
  nextAction: PaymentNextAction;
};

export type ChangePlanOptions = {
  quantity?: number;
  /** Charge or credit the difference for the rest of the period. Default: `payments.subscriptions.prorate`. */
  prorate?: boolean;
};

/**
 * The recurring payments: the plans, synchronized from the recurring prices of the gateways, and the subscriptions
 * of the users to them. The gateway renews a subscription and retries a failed renewal on its own; its webhooks
 * move the records, announced as `subscription.*` and `invoice.*` events. With `payments.subscriptions.enabled` off
 * every call but `createPortalSession` fails with `PAYMENT_SUBSCRIPTIONS_DISABLED`.
 *
 * @example
 * const subscriptions = inject(SubscriptionsService);
 * const { subscription, nextAction } = await subscriptions.subscribe({
 *   userId: user.id,
 *   email: user.email,
 *   plan: 'pro-monthly'
 * });
 * if (await subscriptions.isActive(user.id, 'pro-monthly')) { ... }
 */
export class SubscriptionsService {
  /** @internal */
  private readonly _store = new PaymentStore();
  /** @internal */
  private readonly _sync = new PaymentSync(this._store);
  /** @internal */
  private readonly _registry = gatewayRegistry();
  /** @internal */
  private readonly _events = inject(PaymentEvents);
  /** @internal */
  private readonly _payments = inject(PaymentsService);

  /**
   * Reads the recurring prices of a gateway into the plans: a price is the plan of its key (its lookup key at the
   * gateway, otherwise its ID), and a price that is gone makes its plan inactive.
   *
   * @param {string} [gateway] - The name of the gateway. Default: every gateway with prices.
   * @return {Promise<PaymentPlanRecord[]>} The plans of the gateways read.
   * @throws {PaymentError} `PAYMENT_SUBSCRIPTIONS_DISABLED` with `payments.subscriptions.enabled` off, as every
   * method reading or writing a plan, a subscription or an invoice.
   */
  public async syncPlans(gateway?: string): Promise<PaymentPlanRecord[]> {
    this.enabled();
    const plans: PaymentPlanRecord[] = [];
    for (const provider of gateway ? [gateway] : this._registry.names()) {
      const driver = await this._registry.gateway(provider);
      if (!driver.supports('prices')) {
        continue;
      }
      const prices = await this._payments.call(provider, 'listPrices', () =>
        driver.listPrices()
      );
      for (const price of prices) {
        const data = {
          key: price.key ?? price.id,
          name: price.name ?? null,
          amount: price.amount,
          currency: price.currency,
          interval: price.interval,
          intervalCount: price.intervalCount,
          trialDays: price.trialDays ?? null,
          active: price.active
        };
        const where = { provider, providerPriceId: price.id };
        const existing = await this._store.plans.find(where);
        plans.push(
          existing
            ? await this._store.plans.update(existing.id, data)
            : await this._store.plans.create({ ...where, ...data })
        );
      }
      await this._store.plans.updateWhere(
        {
          provider,
          active: true,
          providerPriceId: { notIn: prices.map((price) => price.id) }
        },
        { active: false }
      );
      logger.debug({ gateway: provider, plans: prices.length }, 'Plans read');
    }
    return plans;
  }

  /**
   * Lists the plans users can subscribe to.
   *
   * @param {string} [gateway] - The name of a gateway. Default: the plans of every gateway.
   * @return {Promise<PaymentPlanRecord[]>} The active plans, the cheapest first.
   */
  public async listPlans(gateway?: string): Promise<PaymentPlanRecord[]> {
    this.enabled();
    return this._store.plans.list(
      { active: true, ...(gateway ? { provider: gateway } : {}) },
      { orderBy: { amount: 'asc' } }
    );
  }

  /**
   * Returns the plan of a key at a gateway.
   *
   * @param {string} key - The key of the plan.
   * @param {string} gateway - The name of the gateway.
   * @return {Promise<PaymentPlanRecord>} The plan.
   * @throws {PaymentError} `PAYMENT_PLAN_UNKNOWN` for no active plan of the key at the gateway.
   */
  public async getPlan(
    key: string,
    gateway: string
  ): Promise<PaymentPlanRecord> {
    this.enabled();
    const plan = await this._store.plans.find({
      key,
      provider: gateway,
      active: true
    });
    if (!plan) {
      throw new PaymentError(
        ErrorCode.PaymentPlanUnknown,
        `No plan '${key}' of the '${gateway}' gateway, read its prices with the payments-sync-plans task`,
        { plan: key }
      );
    }
    return plan;
  }

  /**
   * Subscribes a user to a plan, charged to a saved payment method. Without one, or when the bank wants the first
   * payment confirmed, the subscription stays `incomplete` until the client confirms the `clientSecret` of the next
   * action. A call with the `idempotencyKey` of an earlier one returns its subscription, or sends it to the gateway
   * again when the gateway never answered, for 23 hours.
   *
   * @param {SubscribeInput} input - The user, the plan, and the gateway or the country and currency selecting it.
   * @return {Promise<SubscriptionResult>} The subscription and what its client does next.
   * @throws {PaymentError} `PAYMENT_PLAN_UNKNOWN`, `PAYMENT_METHOD_NOT_FOUND`, `PAYMENT_CAPABILITY_UNSUPPORTED`,
   * `PAYMENT_REQUEST_INVALID` for the idempotency key of another call, or the error of the gateway. After
   * `PAYMENT_GATEWAY_UNAVAILABLE` the subscription stays `incomplete`, since the gateway may have started it, and its
   * webhook then activates it.
   */
  public async subscribe(input: SubscribeInput): Promise<SubscriptionResult> {
    this.enabled();
    const existing = await this.findByKey(input, false);
    if (existing && !isUnsent(existing)) {
      return this.sync(existing.id);
    }
    const customer = await this._payments.ensureCustomer({
      ...input,
      gateway: existing?.provider ?? input.gateway
    });
    const { provider } = customer;
    await this._payments.require(provider, 'subscriptions');
    const plan = await this.getPlan(input.plan, provider);
    const method = input.paymentMethodId
      ? await this._payments.getPaymentMethod(input.paymentMethodId)
      : null;
    if (method && method.customerId !== customer.id) {
      throw new PaymentError(
        ErrorCode.PaymentMethodNotFound,
        `No payment method '${method.id}' of the customer found`,
        { id: method.id }
      );
    }
    const { record, created } = existing
      ? { record: existing, created: false }
      : await this.createRecord(input, customer.id, plan, false);
    if (!isUnsent(record)) {
      return this.sync(record.id);
    }
    assertResendable(record);

    let subscription: GatewaySubscription;
    try {
      subscription = await this._payments.call(
        provider,
        'createSubscription',
        (gateway) =>
          gateway.createSubscription({
            customerId: customer.providerCustomerId,
            priceId: record.providerPriceId,
            quantity: input.quantity,
            trialDays: input.trialDays ?? plan.trialDays ?? undefined,
            paymentMethodId: method?.providerPaymentMethodId,
            idempotencyKey: `subscription-${record.id}`,
            metadata: {
              ...input.metadata,
              [SUBSCRIPTION_METADATA_KEY]: record.id
            }
          })
      );
    } catch (e) {
      // Without an answer, of this call or of the first one of its key, the gateway may have created it: the record
      // waits for its webhook
      if (created && isRefusal(e)) {
        await this.abandon(record);
      }
      throw e;
    }
    return this.applied(provider, subscription, record.id);
  }

  /**
   * Starts a subscription on a hosted page of the gateway, where the customer is sent with the `redirect` of the
   * next action and enters their payment method. The subscription starts with the webhook of the completed page. A
   * call with the `idempotencyKey` of an earlier one returns the same page.
   *
   * @param {SubscriptionCheckoutInput} input - The user, the plan, and where the customer lands afterwards.
   * @return {Promise<SubscriptionResult>} The subscription, `incomplete`, and the redirect to its page.
   * @throws {PaymentError} `PAYMENT_PLAN_UNKNOWN`, `PAYMENT_CAPABILITY_UNSUPPORTED`, `PAYMENT_REQUEST_INVALID` for
   * the idempotency key of another call, or the error of the gateway.
   */
  public async createCheckout(
    input: SubscriptionCheckoutInput
  ): Promise<SubscriptionResult> {
    this.enabled();
    const existing = await this.findByKey(input, true);
    if (existing && !isUnsent(existing)) {
      return this.sync(existing.id);
    }
    const customer = await this._payments.ensureCustomer({
      ...input,
      gateway: existing?.provider ?? input.gateway
    });
    const { provider } = customer;
    await this._payments.require(provider, 'subscriptions');
    await this._payments.require(provider, 'checkout');
    const plan = await this.getPlan(input.plan, provider);
    const { record, created } = existing
      ? { record: existing, created: false }
      : await this.createRecord(input, customer.id, plan, true);
    if (!isUnsent(record)) {
      return this.sync(record.id);
    }
    assertResendable(record);
    const successUrl =
      input.successUrl ?? paymentsConfig.SUCCESS_URL ?? appConfig.HOSTNAME;
    try {
      const checkout = await this._payments.call(
        provider,
        'createCheckout',
        (gateway) =>
          gateway.createCheckout({
            mode: 'subscription',
            priceId: record.providerPriceId,
            quantity: input.quantity,
            trialDays: input.trialDays ?? plan.trialDays ?? undefined,
            customerId: customer.providerCustomerId,
            locale: input.locale,
            idempotencyKey: `checkout-${record.id}`,
            successUrl,
            cancelUrl:
              input.cancelUrl ?? paymentsConfig.CANCEL_URL ?? successUrl,
            metadata: {
              ...input.metadata,
              [SUBSCRIPTION_METADATA_KEY]: record.id
            }
          })
      );
      return {
        subscription: record,
        nextAction: checkout.url
          ? { type: 'redirect', url: checkout.url }
          : { type: 'none' }
      };
    } catch (e) {
      // Nobody has the address of the page, so only a call with the same key may still open it
      if (created && (!input.idempotencyKey || isRefusal(e))) {
        await this.abandon(record);
      }
      throw e;
    }
  }

  /**
   * Returns a subscription.
   *
   * @param {string} id - The ID of the subscription.
   * @return {Promise<PaymentSubscriptionRecord>} The subscription.
   * @throws {PaymentError} `PAYMENT_SUBSCRIPTION_NOT_FOUND` for an unknown subscription.
   */
  public async getSubscription(id: string): Promise<PaymentSubscriptionRecord> {
    this.enabled();
    const subscription = await this._store.subscriptions.findById(id);
    if (!subscription) {
      throw new PaymentError(
        ErrorCode.PaymentSubscriptionNotFound,
        `No subscription '${id}' found`,
        { id }
      );
    }
    return subscription;
  }

  /**
   * Finds the subscription of a user that is not canceled, the newest one.
   *
   * @param {string | number} userId - The ID of the user.
   * @param {string} [plan] - The key of a plan. Default: any plan.
   * @return {Promise<PaymentSubscriptionRecord | null>} The subscription, `null` without one.
   */
  public async findSubscription(
    userId: string | number,
    plan?: string
  ): Promise<PaymentSubscriptionRecord | null> {
    this.enabled();
    return this._store.subscriptions.find(
      {
        userId: String(userId),
        status: { notIn: ['canceled', 'incomplete'] },
        ...(plan ? { planKey: plan } : {})
      },
      { createdAt: 'desc' }
    );
  }

  /**
   * Tells whether a user has what a subscription pays for: one that is active or in its trial, or one whose renewal
   * failed less than `payments.subscriptions.gracePeriod` ago, while the gateway retries the payment.
   *
   * @param {string | number} userId - The ID of the user.
   * @param {string} [plan] - The key of a plan. Default: any plan.
   * @param {Date} [now] - The current time.
   * @return {Promise<boolean>} `true` with such a subscription.
   */
  public async isActive(
    userId: string | number,
    plan?: string,
    now: Date = new Date()
  ): Promise<boolean> {
    this.enabled();
    const graceStart = new Date(
      now.valueOf() - paymentsSubscriptionsConfig.GRACE_PERIOD
    );
    const count = await this._store.subscriptions.count({
      userId: String(userId),
      ...(plan ? { planKey: plan } : {}),
      OR: [
        { status: { in: ACTIVE_SUBSCRIPTION_STATUSES } },
        { status: 'pastDue', pastDueAt: { gt: graceStart } }
      ]
    });
    return count > 0;
  }

  /**
   * Cancels a subscription: with the period the customer paid for, or at once.
   *
   * @param {string} id - The ID of the subscription.
   * @param {boolean} [atPeriodEnd=true] - Keep it until the end of its period, `false` to end it at once.
   * @return {Promise<PaymentSubscriptionRecord>} The subscription.
   * @throws {PaymentError} `PAYMENT_SUBSCRIPTION_NOT_FOUND`, `PAYMENT_INVALID_STATE` for a canceled subscription.
   */
  public async cancel(
    id: string,
    atPeriodEnd: boolean = true
  ): Promise<PaymentSubscriptionRecord> {
    const record = await this.started(id, 'cancel');
    const subscription = await this._payments.call(
      record.provider,
      atPeriodEnd ? 'updateSubscription' : 'cancelSubscription',
      (gateway) =>
        atPeriodEnd
          ? gateway.updateSubscription(record.providerSubscriptionId!, {
              cancelAtPeriodEnd: true
            })
          : gateway.cancelSubscription(record.providerSubscriptionId!)
    );
    return (await this.applied(record.provider, subscription, id)).subscription;
  }

  /**
   * Keeps a subscription that was canceled with the end of its period.
   *
   * @param {string} id - The ID of the subscription.
   * @return {Promise<PaymentSubscriptionRecord>} The subscription.
   * @throws {PaymentError} `PAYMENT_SUBSCRIPTION_NOT_FOUND`, `PAYMENT_INVALID_STATE` for a subscription that ended.
   */
  public async resume(id: string): Promise<PaymentSubscriptionRecord> {
    const record = await this.started(id, 'resume');
    const subscription = await this._payments.call(
      record.provider,
      'updateSubscription',
      (gateway) =>
        gateway.updateSubscription(record.providerSubscriptionId!, {
          cancelAtPeriodEnd: false
        })
    );
    return (await this.applied(record.provider, subscription, id)).subscription;
  }

  /**
   * Moves a subscription to another plan of its gateway.
   *
   * @param {string} id - The ID of the subscription.
   * @param {string} plan - The key of the new plan.
   * @param {ChangePlanOptions} [options] - The quantity, and whether the difference is charged.
   * @return {Promise<PaymentSubscriptionRecord>} The subscription.
   * @throws {PaymentError} `PAYMENT_SUBSCRIPTION_NOT_FOUND`, `PAYMENT_INVALID_STATE`, `PAYMENT_PLAN_UNKNOWN`.
   */
  public async changePlan(
    id: string,
    plan: string,
    options: ChangePlanOptions = {}
  ): Promise<PaymentSubscriptionRecord> {
    const record = await this.started(id, 'change the plan of');
    const next = await this.getPlan(plan, record.provider);
    const subscription = await this._payments.call(
      record.provider,
      'updateSubscription',
      (gateway) =>
        gateway.updateSubscription(record.providerSubscriptionId!, {
          priceId: next.providerPriceId,
          quantity: options.quantity,
          prorate: options.prorate ?? paymentsSubscriptionsConfig.PRORATE
        })
    );
    return (await this.applied(record.provider, subscription, id)).subscription;
  }

  /**
   * Reads a subscription from its gateway and applies its state.
   *
   * @param {string} id - The ID of the subscription.
   * @return {Promise<SubscriptionResult>} The subscription and what its client does next.
   * @throws {PaymentError} `PAYMENT_SUBSCRIPTION_NOT_FOUND` for an unknown subscription.
   */
  public async sync(id: string): Promise<SubscriptionResult> {
    const record = await this.getSubscription(id);
    if (!record.providerSubscriptionId) {
      return { subscription: record, nextAction: { type: 'none' } };
    }
    const subscription = await this._payments.call(
      record.provider,
      'getSubscription',
      (gateway) => gateway.getSubscription(record.providerSubscriptionId!)
    );
    return this.applied(record.provider, subscription, id);
  }

  /**
   * Lists the invoices of a subscription, the newest first.
   *
   * @param {string} id - The ID of the subscription.
   * @return {Promise<PaymentInvoiceRecord[]>} The invoices.
   */
  public async listInvoices(id: string): Promise<PaymentInvoiceRecord[]> {
    this.enabled();
    return this._store.invoices.list(
      { subscriptionId: id },
      { orderBy: { createdAt: 'desc' } }
    );
  }

  /**
   * Creates a session of the page of the gateway where a user manages their payment methods, subscriptions and
   * invoices.
   *
   * @param {PaymentCustomerInput} input - The user, and the gateway or the country and currency selecting it.
   * @param {string} [returnUrl] - Where the page sends the user back. Default: `payments.successUrl`.
   * @return {Promise<string>} The URL of the session.
   * @throws {PaymentError} `PAYMENT_CAPABILITY_UNSUPPORTED` for a gateway without such a page.
   */
  public async createPortalSession(
    input: PaymentCustomerInput,
    returnUrl?: string
  ): Promise<string> {
    const customer = await this._payments.ensureCustomer(input);
    await this._payments.require(customer.provider, 'portal');
    const session = await this._payments.call(
      customer.provider,
      'createPortalSession',
      (gateway) =>
        gateway.createPortalSession(
          customer.providerCustomerId,
          returnUrl ?? paymentsConfig.SUCCESS_URL ?? appConfig.HOSTNAME
        )
    );
    return session.url;
  }

  /**
   * Reads the subscriptions whose period ended, or that never completed, from their gateways again, catching the
   * webhooks never received, and gives up the ones left `incomplete` longer than `payments.pendingTtl`.
   *
   * @param {Date} now - The current time.
   * @param {number} limit - The most subscriptions to read.
   * @return {Promise<number>} The number of subscriptions read.
   */
  public async reconcile(now: Date, limit: number): Promise<number> {
    this.enabled();
    const before = new Date(now.valueOf() - paymentsConfig.RECONCILE_AFTER);
    const stale = await this._store.subscriptions.list(
      {
        updatedAt: { lt: before },
        OR: [
          { status: { in: ['incomplete', 'pastDue', 'unpaid'] } },
          {
            status: { in: ['active', 'trialing'] },
            currentPeriodEnd: { lt: before }
          }
        ]
      },
      { orderBy: { updatedAt: 'asc' }, take: limit }
    );
    let handled = 0;
    for (const record of stale) {
      try {
        const { subscription } = await this.sync(record.id);
        const expired =
          paymentsConfig.PENDING_TTL > 0 &&
          subscription.status === 'incomplete' &&
          subscription.createdAt.valueOf() <
            now.valueOf() - paymentsConfig.PENDING_TTL;
        if (expired && !subscription.providerSubscriptionId) {
          await this.abandon(subscription);
        } else if (subscription.status === record.status) {
          await this._store.subscriptions.update(record.id, { updatedAt: now });
        }
        handled++;
      } catch (e) {
        logger.warn(
          { err: e, subscription: record.id, gateway: record.provider },
          'Subscription not reconciled'
        );
      }
    }
    return handled;
  }

  /** Fails a call needing the models of the subscriptions, which have no tables when they are off. @internal */
  private enabled(): void {
    if (!paymentsSubscriptionsConfig.ENABLED) {
      throw new PaymentError(
        ErrorCode.PaymentSubscriptionsDisabled,
        'The subscriptions are disabled, enable them with the payments.subscriptions.enabled config'
      );
    }
  }

  /**
   * Returns the subscription of the idempotency key of a call.
   *
   * @throws {PaymentError} `PAYMENT_REQUEST_INVALID` when the key was used for another subscription.
   * @internal
   */
  private async findByKey(
    input: SubscribeInput | SubscriptionCheckoutInput,
    checkout: boolean
  ): Promise<PaymentSubscriptionRecord | null> {
    const { idempotencyKey } = input;
    const existing = idempotencyKey
      ? await this._store.subscriptions.find({ idempotencyKey })
      : null;
    if (
      existing &&
      (existing.userId !== String(input.userId) ||
        existing.planKey !== input.plan ||
        existing.quantity !== (input.quantity ?? 1) ||
        existing.checkout !== checkout)
    ) {
      throw new PaymentError(
        ErrorCode.PaymentRequestInvalid,
        'The idempotency key was used for a subscription of another user, plan, quantity or method',
        {
          gateway: existing.provider,
          operation: checkout ? 'createCheckout' : 'createSubscription',
          param: 'idempotencyKey'
        }
      );
    }
    return existing;
  }

  /**
   * Stores the subscription before the gateway is called, so its webhooks always find it, or returns the one another
   * call stored with the idempotency key first.
   *
   * @internal
   */
  private async createRecord(
    input: SubscribeInput | SubscriptionCheckoutInput,
    customerId: string,
    plan: PaymentPlanRecord,
    checkout: boolean
  ): Promise<{ record: PaymentSubscriptionRecord; created: boolean }> {
    try {
      const record = await this._store.subscriptions.create({
        provider: plan.provider,
        status: 'incomplete',
        userId: String(input.userId),
        customerId,
        planId: plan.id,
        planKey: plan.key,
        providerPriceId: plan.providerPriceId,
        quantity: input.quantity ?? 1,
        idempotencyKey: input.idempotencyKey ?? null,
        checkout,
        metadata: input.metadata ?? null
      });
      return { record, created: true };
    } catch (e) {
      const existing = isUniqueViolation(e)
        ? await this.findByKey(input, checkout)
        : null;
      if (!existing) {
        throw e;
      }
      return { record: existing, created: false };
    }
  }

  /** Ends the record of a subscription the gateway never created. @internal */
  private async abandon(record: PaymentSubscriptionRecord): Promise<void> {
    const now = new Date();
    await this._store.subscriptions.updateWhere(
      { id: record.id, status: 'incomplete', providerSubscriptionId: null },
      { status: 'canceled', canceledAt: now, endedAt: now }
    );
  }

  /** @internal */
  private async started(
    id: string,
    action: string
  ): Promise<PaymentSubscriptionRecord> {
    const record = await this.getSubscription(id);
    if (record.status === 'canceled' || !record.providerSubscriptionId) {
      throw new PaymentError(
        ErrorCode.PaymentInvalidState,
        `Cannot ${action} the subscription '${id}', it is ${record.status}`,
        { id, status: record.status, action }
      );
    }
    return record;
  }

  /** Applies a subscription of a gateway to its record, and announces what changed. @internal */
  private async applied(
    provider: string,
    subscription: GatewaySubscription,
    recordId: string
  ): Promise<SubscriptionResult> {
    const applied = await this._sync.applySubscription(provider, subscription, {
      recordId
    });
    await this._events.dispatch(applied.events);
    return {
      subscription: applied.record ?? (await this.getSubscription(recordId)),
      nextAction: this._payments.withPublicKey(
        provider,
        subscription.nextAction
      )
    };
  }
}

/** Tells whether the gateway never answered the call creating a subscription, or its page was not completed yet. */
function isUnsent(record: PaymentSubscriptionRecord): boolean {
  return record.status === 'incomplete' && !record.providerSubscriptionId;
}

/** Refuses to send a subscription again whose first call the gateway may have forgotten, which would start two. */
function assertResendable(record: PaymentSubscriptionRecord): void {
  if (!isResendable(record)) {
    throw new PaymentError(
      ErrorCode.PaymentInvalidState,
      `Cannot retry the subscription '${record.id}', it is ${record.status}`,
      { id: record.id, status: record.status, action: 'retry' }
    );
  }
}

/** Tells an answer of the gateway refusing a call from a missing one, after which the call may have been made. */
function isRefusal(error: unknown): boolean {
  return (
    isAppweaverError(error) && !error.is(ErrorCode.PaymentGatewayUnavailable)
  );
}
