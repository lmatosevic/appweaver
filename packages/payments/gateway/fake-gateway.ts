import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  appConfig,
  ErrorCode,
  HealthCheckResult,
  PaymentError
} from '@appweaver/common';
import {
  GatewayCheckout,
  GatewayCheckoutInput,
  GatewayCustomer,
  GatewayCustomerInput,
  GatewayEvent,
  GatewayEventData,
  GatewayInvoice,
  GatewayPayment,
  GatewayPaymentInput,
  GatewayPaymentMethod,
  GatewayPrice,
  GatewayRefund,
  GatewayRefundInput,
  GatewaySetup,
  GatewaySubscription,
  GatewaySubscriptionInput,
  GatewaySubscriptionUpdate,
  PaymentCapability,
  PaymentNextAction,
  PlanInterval,
  WebhookHeaders
} from '../types';
import { PaymentGateway } from './payment-gateway';

/** A saved payment method of the fake gateway refused when charged. */
export const FAKE_DECLINED_METHOD = 'pm_fake_declined';

/** A saved payment method of the fake gateway whose payments wait for the customer, like a card with 3D Secure. */
export const FAKE_ACTION_METHOD = 'pm_fake_action';

const SIGNATURE_HEADER = 'x-fake-signature';
const TIMESTAMP_HEADER = 'x-fake-timestamp';
const DEFAULT_SECRET = 'fake';
const DAY = 86_400_000;
const INTERVAL_DAYS: Record<PlanInterval, number> = {
  day: 1,
  week: 7,
  month: 30,
  year: 365
};

/** How the customer of the fake gateway answers a payment waiting for them. */
export type FakeOutcome = 'succeeded' | 'failed' | 'requiresAction';

/** Receives the events of the fake gateway, standing for its webhook endpoint. */
export type FakeEventListener = (
  gateway: string,
  event: GatewayEvent
) => unknown;

type FakeCheckout = GatewayCheckout & { input: GatewayCheckoutInput };
type FakeSetup = GatewaySetup & { customerId: string };

const FAKE_LISTENER = Symbol.for('appweaver.FakePaymentListener');
const FAKE_CHECKOUT_URL = Symbol.for('appweaver.FakeCheckoutUrl');
const globals = globalThis as {
  [FAKE_LISTENER]?: FakeEventListener;
  [FAKE_CHECKOUT_URL]?: string;
};

/**
 * Sets the function receiving the events of the fake gateways, in place of a webhook request. The payment module
 * sets its own, so the events of a fake gateway are processed like the webhooks of a real one.
 *
 * @param {FakeEventListener | undefined} listener - The function, or `undefined` to remove it.
 */
export function onFakePaymentEvent(
  listener: FakeEventListener | undefined
): void {
  globals[FAKE_LISTENER] = listener;
}

/**
 * Sets the base URL of the checkout pages of the fake gateways, the ID of a checkout appended to it.
 *
 * @param {string | undefined} url - The base URL, or `undefined` for the default one.
 */
export function setFakeCheckoutUrl(url: string | undefined): void {
  globals[FAKE_CHECKOUT_URL] = url;
}

/**
 * The built-in `fake` gateway, calling no provider and moving no money, for the tests and the development without
 * an account. A payment with a saved payment method is paid at once ({@link FAKE_DECLINED_METHOD} refuses it,
 * {@link FAKE_ACTION_METHOD} holds it), any other one waits for `confirmPayment`, standing for the customer and the
 * client library of a provider. Every change emits the event a provider would send to the webhook endpoint.
 */
export class FakePaymentGateway extends PaymentGateway {
  public readonly capabilities: readonly PaymentCapability[] = [
    'checkout',
    'manualCapture',
    'savedMethods',
    'subscriptions',
    'portal',
    'prices'
  ];

  /** The events emitted so far, in their order. */
  public readonly events: GatewayEvent[] = [];

  /** @internal */
  private readonly _customers = new Map<string, GatewayCustomer>();
  /** @internal */
  private readonly _defaultMethods = new Map<string, string>();
  /** @internal */
  private readonly _methods = new Map<string, GatewayPaymentMethod>();
  /** @internal */
  private readonly _payments = new Map<string, GatewayPayment>();
  /** @internal */
  private readonly _saveMethod = new Set<string>();
  /** The payments authorized only, captured later. @internal */
  private readonly _manual = new Set<string>();
  /** @internal */
  private readonly _refunds = new Map<string, GatewayRefund>();
  /** @internal */
  private readonly _checkouts = new Map<string, FakeCheckout>();
  /** @internal */
  private readonly _setups = new Map<string, FakeSetup>();
  /** @internal */
  private readonly _prices = new Map<string, GatewayPrice>();
  /** @internal */
  private readonly _subscriptions = new Map<string, GatewaySubscription>();
  /** @internal */
  private readonly _invoices = new Map<string, GatewayInvoice>();
  /** @internal */
  private readonly _idempotent = new Map<string, unknown>();
  /** @internal */
  private _sequence = 0;
  /** @internal */
  private _delivery: Promise<unknown> = Promise.resolve();

  public async createCustomer(
    input: GatewayCustomerInput
  ): Promise<GatewayCustomer> {
    const customer = {
      id: this.id('cus'),
      email: input.email,
      name: input.name
    };
    this._customers.set(customer.id, customer);
    return { ...customer };
  }

  public async updateCustomer(
    customerId: string,
    input: GatewayCustomerInput
  ): Promise<GatewayCustomer> {
    const customer = this.find(this._customers, customerId, 'customer');
    Object.assign(customer, {
      email: input.email ?? customer.email,
      name: input.name ?? customer.name
    });
    return { ...customer };
  }

  public async deleteCustomer(customerId: string): Promise<void> {
    this._customers.delete(customerId);
  }

  public async createPayment(
    input: GatewayPaymentInput
  ): Promise<GatewayPayment> {
    return this.once(input.idempotencyKey, () => {
      if (input.paymentMethodId === FAKE_DECLINED_METHOD) {
        throw new PaymentError(
          ErrorCode.PaymentDeclined,
          'The fake gateway declined the payment method',
          {
            gateway: this.config.name,
            operation: 'createPayment',
            providerCode: 'card_declined',
            declineCode: 'generic_decline'
          }
        );
      }
      const payment = this.newPayment(input);
      if (input.savePaymentMethod) {
        this._saveMethod.add(payment.id);
      }
      if (input.paymentMethodId === FAKE_ACTION_METHOD) {
        this.settle(payment, 'requiresAction');
      } else if (input.paymentMethodId) {
        payment.paymentMethod = this._methods.get(input.paymentMethodId);
        this.settle(payment, 'succeeded');
      }
      return payment;
    });
  }

  public async getPayment(paymentId: string): Promise<GatewayPayment> {
    return { ...this.find(this._payments, paymentId, 'payment') };
  }

  public async capturePayment(
    paymentId: string,
    amount?: number
  ): Promise<GatewayPayment> {
    const payment = this.find(this._payments, paymentId, 'payment');
    if (payment.status !== 'authorized') {
      throw this.invalid('capturePayment', 'The payment is not authorized');
    }
    payment.status = 'succeeded';
    payment.amountCaptured = Math.min(amount ?? payment.amount, payment.amount);
    this.emit('payment.captured', { kind: 'payment', payment: { ...payment } });
    return { ...payment };
  }

  public async cancelPayment(paymentId: string): Promise<GatewayPayment> {
    const payment = this.find(this._payments, paymentId, 'payment');
    if (payment.status === 'succeeded' || payment.status === 'canceled') {
      throw this.invalid('cancelPayment', `The payment is ${payment.status}`);
    }
    payment.status = 'canceled';
    payment.nextAction = { type: 'none' };
    this.emit('payment.canceled', { kind: 'payment', payment: { ...payment } });
    return { ...payment };
  }

  public async refundPayment(
    input: GatewayRefundInput
  ): Promise<GatewayRefund> {
    return this.once(input.idempotencyKey, () => {
      const payment = this.find(this._payments, input.paymentId, 'payment');
      const refundable = payment.amountCaptured - payment.amountRefunded;
      const amount = input.amount ?? refundable;
      if (
        payment.status !== 'succeeded' ||
        amount <= 0 ||
        amount > refundable
      ) {
        throw this.invalid('refundPayment', 'The amount cannot be refunded');
      }
      const refund: GatewayRefund = {
        id: this.id('re'),
        paymentId: payment.id,
        amount,
        currency: payment.currency,
        status: 'succeeded',
        reason: input.reason
      };
      payment.amountRefunded += amount;
      this._refunds.set(refund.id, refund);
      this.emit('refund.succeeded', { kind: 'refund', refund: { ...refund } });
      return { ...refund };
    });
  }

  public async createCheckout(
    input: GatewayCheckoutInput
  ): Promise<GatewayCheckout> {
    return this.once(input.idempotencyKey, () => {
      if (input.mode === 'subscription') {
        this.find(this._prices, input.priceId ?? '', 'price');
      }
      const id = this.id('cs');
      const checkout: FakeCheckout = {
        id,
        status: 'open',
        url: `${globals[FAKE_CHECKOUT_URL] ?? `${appConfig.HOSTNAME}/payments/fake/checkout`}/${this.config.name}/${id}`,
        customerId: input.customerId,
        metadata: input.metadata,
        input
      };
      this._checkouts.set(id, checkout);
      return publicCheckout(checkout);
    });
  }

  public async getCheckout(checkoutId: string): Promise<GatewayCheckout> {
    return publicCheckout(this.find(this._checkouts, checkoutId, 'checkout'));
  }

  public async expireCheckout(checkoutId: string): Promise<GatewayCheckout> {
    const checkout = this.find(this._checkouts, checkoutId, 'checkout');
    if (checkout.status === 'open') {
      checkout.status = 'expired';
      checkout.url = undefined;
      this.emit('checkout.expired', {
        kind: 'checkout',
        checkout: publicCheckout(checkout)
      });
    }
    return publicCheckout(checkout);
  }

  public async createSetup(customerId: string): Promise<GatewaySetup> {
    this.find(this._customers, customerId, 'customer');
    const id = this.id('seti');
    const setup: FakeSetup = {
      id,
      status: 'pending',
      nextAction: this.confirmAction(id),
      customerId
    };
    this._setups.set(id, setup);
    return publicSetup(setup);
  }

  public async listPaymentMethods(
    customerId: string
  ): Promise<GatewayPaymentMethod[]> {
    return [...this._methods.values()]
      .filter((method) => method.customerId === customerId)
      .map((method) => ({ ...method }));
  }

  public async detachPaymentMethod(paymentMethodId: string): Promise<void> {
    const method = this.find(this._methods, paymentMethodId, 'payment method');
    this._methods.delete(paymentMethodId);
    this.emit('payment_method.detached', {
      kind: 'paymentMethod',
      paymentMethod: { ...method },
      detached: true
    });
  }

  public async setDefaultPaymentMethod(
    customerId: string,
    paymentMethodId: string
  ): Promise<void> {
    this.find(this._methods, paymentMethodId, 'payment method');
    this._defaultMethods.set(customerId, paymentMethodId);
  }

  public async createSubscription(
    input: GatewaySubscriptionInput
  ): Promise<GatewaySubscription> {
    return this.once(input.idempotencyKey, () => {
      this.find(this._customers, input.customerId, 'customer');
      const price = this.find(this._prices, input.priceId, 'price');
      const now = Date.now();
      const trialDays = input.trialDays ?? price.trialDays ?? 0;
      const methodId =
        input.paymentMethodId ??
        this._defaultMethods.get(input.customerId) ??
        [...this._methods.values()].find(
          (method) => method.customerId === input.customerId
        )?.id;
      const subscription: GatewaySubscription = {
        id: this.id('sub'),
        status: 'incomplete',
        customerId: input.customerId,
        priceId: price.id,
        quantity: input.quantity ?? 1,
        cancelAtPeriodEnd: false,
        livemode: false,
        nextAction: { type: 'none' },
        metadata: input.metadata ?? {},
        currentPeriodStart: new Date(now),
        currentPeriodEnd: new Date(now + (trialDays || periodDays(price)) * DAY)
      };
      this._subscriptions.set(subscription.id, subscription);
      if (trialDays > 0) {
        subscription.status = 'trialing';
        subscription.trialEnd = subscription.currentPeriodEnd;
        this.emitSubscription('subscription.created', subscription);
      } else {
        const payment = this.bill(subscription, methodId);
        subscription.nextAction = payment.nextAction;
        this.emitSubscription('subscription.created', subscription);
      }
      return subscription;
    });
  }

  public async getSubscription(
    subscriptionId: string
  ): Promise<GatewaySubscription> {
    return {
      ...this.find(this._subscriptions, subscriptionId, 'subscription')
    };
  }

  public async updateSubscription(
    subscriptionId: string,
    update: GatewaySubscriptionUpdate
  ): Promise<GatewaySubscription> {
    const subscription = this.find(
      this._subscriptions,
      subscriptionId,
      'subscription'
    );
    if (update.priceId) {
      subscription.priceId = this.find(
        this._prices,
        update.priceId,
        'price'
      ).id;
    }
    subscription.quantity = update.quantity ?? subscription.quantity;
    subscription.cancelAtPeriodEnd =
      update.cancelAtPeriodEnd ?? subscription.cancelAtPeriodEnd;
    subscription.metadata = { ...subscription.metadata, ...update.metadata };
    this.emitSubscription('subscription.updated', subscription);
    return { ...subscription };
  }

  public async cancelSubscription(
    subscriptionId: string
  ): Promise<GatewaySubscription> {
    const subscription = this.find(
      this._subscriptions,
      subscriptionId,
      'subscription'
    );
    const now = new Date();
    Object.assign(subscription, {
      status: 'canceled',
      canceledAt: now,
      endedAt: now,
      nextAction: { type: 'none' }
    });
    this.emitSubscription('subscription.deleted', subscription);
    return { ...subscription };
  }

  public async getInvoice(invoiceId: string): Promise<GatewayInvoice> {
    return { ...this.find(this._invoices, invoiceId, 'invoice') };
  }

  public async listPrices(): Promise<GatewayPrice[]> {
    return [...this._prices.values()].map((price) => ({ ...price }));
  }

  public async createPortalSession(
    customerId: string,
    returnUrl: string
  ): Promise<{ url: string }> {
    this.find(this._customers, customerId, 'customer');
    return { url: returnUrl };
  }

  public async verifyWebhook(
    body: Buffer,
    headers: WebhookHeaders,
    tolerance: number
  ): Promise<GatewayEvent> {
    const signature = String(headers[SIGNATURE_HEADER] ?? '');
    const timestamp = Number(headers[TIMESTAMP_HEADER]);
    const expected = this.signature(timestamp, body);
    if (
      signature.length !== expected.length ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    ) {
      throw this.invalidWebhook('The signature does not match');
    }
    // A missing timestamp is NaN, which no comparison would find too old
    if (
      !Number.isFinite(timestamp) ||
      Math.abs(Date.now() - timestamp) > tolerance
    ) {
      throw this.invalidWebhook('The signature is too old');
    }
    return reviveDates(JSON.parse(body.toString('utf8'))) as GatewayEvent;
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    return { success: true };
  }

  /**
   * Signs an event the way the fake gateway sends it, for a request to the webhook endpoint of the gateway.
   *
   * @param {GatewayEvent} event - The event.
   * @param {number} [timestamp] - The time of the signature, now by default.
   * @return The body and the headers of the request.
   */
  public signWebhook(
    event: GatewayEvent,
    timestamp: number = Date.now()
  ): { body: Buffer; headers: Record<string, string> } {
    const body = Buffer.from(JSON.stringify(event));
    return {
      body,
      headers: {
        'content-type': 'application/json',
        [SIGNATURE_HEADER]: this.signature(timestamp, body),
        [TIMESTAMP_HEADER]: String(timestamp)
      }
    };
  }

  /**
   * Returns what a checkout was created with, i.e. for the page standing in for the one of a provider.
   *
   * @param {string} checkoutId - The ID of the checkout.
   * @return {GatewayCheckoutInput} The input of the checkout.
   */
  public checkoutInput(checkoutId: string): GatewayCheckoutInput {
    return this.find(this._checkouts, checkoutId, 'checkout').input;
  }

  /**
   * Adds a recurring price the subscriptions are created with.
   *
   * @param {Partial<GatewayPrice>} price - The price, a monthly one of 1000 `USD` minor units by default.
   * @return {GatewayPrice} The price.
   */
  public addPrice(price: Partial<GatewayPrice> = {}): GatewayPrice {
    const added: GatewayPrice = {
      id: price.id ?? this.id('price'),
      amount: 1000,
      currency: 'USD',
      interval: 'month',
      intervalCount: 1,
      active: true,
      ...price
    };
    this._prices.set(added.id, added);
    return { ...added };
  }

  /**
   * Saves a card to a customer, as when the customer completes a setup.
   *
   * @param {string} customerId - The ID of the customer.
   * @param {Partial<GatewayPaymentMethod>} [card] - The details of the card, a Visa ending with 4242 by default.
   * @return {Promise<GatewayPaymentMethod>} The payment method, once its event is delivered.
   */
  public async attachPaymentMethod(
    customerId: string,
    card: Partial<GatewayPaymentMethod> = {}
  ): Promise<GatewayPaymentMethod> {
    const method = this.newMethod(customerId, card);
    await this.flush();
    return method;
  }

  /**
   * Answers a payment waiting for the customer, as the client library of a provider does with a card.
   *
   * @param {string} paymentId - The ID of the payment at the gateway.
   * @param {FakeOutcome} [outcome='succeeded'] - Whether the payment is paid, refused or held by the bank.
   * @return {Promise<GatewayPayment>} The payment, once its events are delivered.
   */
  public async confirmPayment(
    paymentId: string,
    outcome: FakeOutcome = 'succeeded'
  ): Promise<GatewayPayment> {
    const payment = this.find(this._payments, paymentId, 'payment');
    if (payment.status === 'succeeded' || payment.status === 'canceled') {
      throw this.invalid('confirmPayment', `The payment is ${payment.status}`);
    }
    if (outcome === 'succeeded' && payment.customerId) {
      payment.paymentMethod ??= this._saveMethod.has(payment.id)
        ? this.newMethod(payment.customerId)
        : undefined;
    }
    this.settle(payment, outcome);
    await this.flush();
    return { ...payment };
  }

  /**
   * Completes a setup, saving a card to its customer.
   *
   * @param {string} setupId - The ID of the setup.
   * @return {Promise<GatewayPaymentMethod>} The saved payment method, once its event is delivered.
   */
  public async confirmSetup(setupId: string): Promise<GatewayPaymentMethod> {
    const setup = this.find(this._setups, setupId, 'setup');
    const method = this.newMethod(setup.customerId);
    Object.assign(setup, {
      status: 'succeeded',
      paymentMethodId: method.id,
      nextAction: { type: 'none' }
    });
    await this.flush();
    return method;
  }

  /**
   * Completes a checkout as the customer paying on its page does, or leaves it unpaid.
   *
   * @param {string} checkoutId - The ID of the checkout.
   * @param {'succeeded' | 'expired'} [outcome='succeeded'] - Whether the customer paid or the page expired.
   * @return {Promise<GatewayCheckout>} The checkout, once its events are delivered.
   */
  public async completeCheckout(
    checkoutId: string,
    outcome: 'succeeded' | 'expired' = 'succeeded'
  ): Promise<GatewayCheckout> {
    const checkout = this.find(this._checkouts, checkoutId, 'checkout');
    if (checkout.status !== 'open') {
      return publicCheckout(checkout);
    }
    const { input } = checkout;
    if (outcome === 'expired') {
      checkout.status = 'expired';
    } else if (input.mode === 'subscription') {
      const customerId = input.customerId ?? (await this.createCustomer({})).id;
      const method = this.newMethod(customerId);
      const subscription = await this.createSubscription({
        customerId,
        priceId: input.priceId!,
        quantity: input.quantity,
        trialDays: input.trialDays,
        paymentMethodId: method.id,
        metadata: input.metadata,
        idempotencyKey: `checkout:${checkout.id}`
      });
      Object.assign(checkout, {
        status: 'complete',
        customerId,
        subscriptionId: subscription.id
      });
    } else {
      const payment = this.newPayment({
        amount: input.amount ?? 0,
        currency: input.currency ?? 'USD',
        captureMethod: input.captureMethod ?? 'automatic',
        customerId: input.customerId,
        metadata: input.metadata,
        idempotencyKey: `checkout:${checkout.id}`
      });
      Object.assign(checkout, { status: 'complete', paymentId: payment.id });
      this.settle(payment, 'succeeded');
    }
    checkout.url = undefined;
    this.emit(`checkout.${checkout.status}`, {
      kind: 'checkout',
      checkout: publicCheckout(checkout)
    });
    await this.flush();
    return publicCheckout(checkout);
  }

  /**
   * Starts the next period of a subscription and collects its invoice, as a provider does when the period ends.
   *
   * @param {string} subscriptionId - The ID of the subscription at the gateway.
   * @param {'succeeded' | 'failed'} [outcome='succeeded'] - Whether the renewal is paid.
   * @return {Promise<GatewaySubscription>} The subscription, once its events are delivered.
   */
  public async renewSubscription(
    subscriptionId: string,
    outcome: 'succeeded' | 'failed' = 'succeeded'
  ): Promise<GatewaySubscription> {
    const subscription = this.find(
      this._subscriptions,
      subscriptionId,
      'subscription'
    );
    if (subscription.cancelAtPeriodEnd) {
      return this.cancelSubscription(subscriptionId).then(async (canceled) => {
        await this.flush();
        return canceled;
      });
    }
    const price = this.find(this._prices, subscription.priceId, 'price');
    const start = subscription.currentPeriodEnd ?? new Date();
    subscription.currentPeriodStart = start;
    subscription.currentPeriodEnd = new Date(
      start.getTime() + periodDays(price) * DAY
    );
    subscription.trialEnd = undefined;
    this.bill(
      subscription,
      outcome === 'failed'
        ? FAKE_DECLINED_METHOD
        : (this._defaultMethods.get(subscription.customerId) ??
            this.newMethod(subscription.customerId).id)
    );
    this.emitSubscription('subscription.updated', subscription);
    await this.flush();
    return { ...subscription };
  }

  /**
   * Announces the end of the trial of a subscription, as a provider does a few days before it.
   *
   * @param {string} subscriptionId - The ID of the subscription at the gateway.
   */
  public async announceTrialEnd(subscriptionId: string): Promise<void> {
    const subscription = this.find(
      this._subscriptions,
      subscriptionId,
      'subscription'
    );
    this.emit('subscription.trial_will_end', {
      kind: 'subscription',
      subscription: { ...subscription },
      trialWillEnd: true
    });
    await this.flush();
  }

  /**
   * Opens a dispute of a paid payment, then closes it when an outcome is given.
   *
   * @param {string} paymentId - The ID of the payment at the gateway.
   * @param {'won' | 'lost'} [outcome] - How the dispute ends, left open without it.
   */
  public async disputePayment(
    paymentId: string,
    outcome?: 'won' | 'lost'
  ): Promise<void> {
    const payment = this.find(this._payments, paymentId, 'payment');
    const dispute = {
      id: `dp_fake_${payment.id}`,
      paymentId: payment.id,
      amount: payment.amountCaptured,
      currency: payment.currency,
      reason: 'fraudulent'
    };
    this.emit(outcome ? 'dispute.closed' : 'dispute.created', {
      kind: 'dispute',
      dispute: { ...dispute, status: outcome ?? 'pending' }
    });
    await this.flush();
  }

  /**
   * Waits until every event emitted so far is delivered to the listener.
   *
   * @return {Promise<void>} A promise resolved once the events are delivered.
   */
  public async flush(): Promise<void> {
    await this._delivery;
  }

  /** @internal */
  private id(prefix: string): string {
    return `${prefix}_fake_${++this._sequence}`;
  }

  /** @internal */
  private find<T>(records: Map<string, T>, id: string, what: string): T {
    const record = records.get(id);
    if (!record) {
      throw new PaymentError(
        ErrorCode.PaymentRequestInvalid,
        `The fake gateway has no ${what} '${id}'`,
        {
          gateway: this.config.name,
          status: 404,
          providerCode: 'resource_missing'
        }
      );
    }
    return record;
  }

  /** @internal */
  private invalid(operation: string, message: string): PaymentError {
    return new PaymentError(ErrorCode.PaymentRequestInvalid, message, {
      gateway: this.config.name,
      operation,
      status: 400
    });
  }

  /** @internal */
  private invalidWebhook(reason: string): PaymentError {
    return new PaymentError(
      ErrorCode.PaymentWebhookInvalid,
      `Invalid webhook of the '${this.config.name}' gateway: ${reason}`,
      { gateway: this.config.name, reason }
    );
  }

  /** Returns the result of the first call of a key, like the idempotency keys of a provider. @internal */
  private once<T extends object>(key: string, create: () => T): T {
    if (!this._idempotent.has(key)) {
      this._idempotent.set(key, create());
    }
    return { ...(this._idempotent.get(key) as T) };
  }

  /** @internal */
  private confirmAction(id: string): PaymentNextAction {
    return {
      type: 'confirm',
      clientSecret: `${id}_secret`,
      publicKey: this.config.publicKey
    };
  }

  /** @internal */
  private newPayment(input: GatewayPaymentInput): GatewayPayment {
    const id = this.id('pi');
    const payment: GatewayPayment = {
      id,
      status: 'pending',
      amount: input.amount,
      currency: input.currency,
      amountCaptured: 0,
      amountRefunded: 0,
      livemode: false,
      nextAction: this.confirmAction(id),
      metadata: input.metadata ?? {},
      customerId: input.customerId,
      paymentMethodId: input.paymentMethodId
    };
    this._payments.set(id, payment);
    if (input.captureMethod === 'manual') {
      this._manual.add(id);
    }
    return payment;
  }

  /** @internal */
  private newMethod(
    customerId: string,
    card: Partial<GatewayPaymentMethod> = {}
  ): GatewayPaymentMethod {
    const method: GatewayPaymentMethod = {
      id: this.id('pm'),
      type: 'card',
      brand: 'visa',
      last4: '4242',
      expMonth: 12,
      expYear: new Date().getFullYear() + 3,
      fingerprint: 'fake4242',
      country: 'US',
      ...card,
      customerId
    };
    this._methods.set(method.id, method);
    if (!this._defaultMethods.has(customerId)) {
      this._defaultMethods.set(customerId, method.id);
    }
    this.emit('payment_method.attached', {
      kind: 'paymentMethod',
      paymentMethod: { ...method }
    });
    return { ...method };
  }

  /** Moves a payment to the state of an outcome, and tells its subscription. @internal */
  private settle(payment: GatewayPayment, outcome: FakeOutcome): void {
    if (outcome === 'succeeded') {
      payment.status = this._manual.has(payment.id)
        ? 'authorized'
        : 'succeeded';
      payment.amountCaptured =
        payment.status === 'succeeded' ? payment.amount : 0;
      payment.chargeId = `ch_${payment.id}`;
      payment.receiptUrl = `${appConfig.HOSTNAME}/payments/fake/receipts/${payment.id}`;
      payment.paymentMethodId ??= payment.paymentMethod?.id;
      payment.failureCode = undefined;
      payment.failureMessage = undefined;
      payment.nextAction = { type: 'none' };
    } else if (outcome === 'failed') {
      payment.status = 'failed';
      payment.failureCode = 'card_declined';
      payment.failureMessage = 'The card was declined.';
      payment.nextAction = this.confirmAction(payment.id);
    } else {
      payment.status = 'requiresAction';
      payment.nextAction = this.confirmAction(payment.id);
    }
    this.emit(`payment.${payment.status}`, {
      kind: 'payment',
      payment: { ...payment }
    });
    if (payment.invoiceId) {
      this.settleInvoice(payment);
    }
  }

  /** Creates the invoice of the current period of a subscription and its payment. @internal */
  private bill(
    subscription: GatewaySubscription,
    methodId: string | undefined
  ): GatewayPayment {
    const price = this.find(this._prices, subscription.priceId, 'price');
    const amount = price.amount * subscription.quantity;
    const invoice: GatewayInvoice = {
      id: this.id('in'),
      status: 'open',
      customerId: subscription.customerId,
      subscriptionId: subscription.id,
      amountDue: amount,
      amountPaid: 0,
      currency: price.currency,
      attemptCount: 0,
      livemode: false,
      number: `FAKE-${String(this._sequence).padStart(4, '0')}`,
      periodStart: subscription.currentPeriodStart,
      periodEnd: subscription.currentPeriodEnd
    };
    const payment = this.newPayment({
      amount,
      currency: price.currency,
      captureMethod: 'automatic',
      customerId: subscription.customerId,
      paymentMethodId: methodId,
      metadata: subscription.metadata,
      idempotencyKey: invoice.id
    });
    Object.assign(payment, {
      subscriptionId: subscription.id,
      invoiceId: invoice.id
    });
    invoice.paymentId = payment.id;
    subscription.latestInvoiceId = invoice.id;
    this._invoices.set(invoice.id, invoice);
    if (methodId === FAKE_DECLINED_METHOD) {
      this.settle(payment, 'failed');
    } else if (methodId) {
      this.settle(payment, 'succeeded');
    }
    return payment;
  }

  /** Applies the payment of an invoice to it and to its subscription. @internal */
  private settleInvoice(payment: GatewayPayment): void {
    const invoice = this._invoices.get(payment.invoiceId!);
    const subscription = this._subscriptions.get(payment.subscriptionId ?? '');
    if (!invoice || !subscription) {
      return;
    }
    invoice.attemptCount += 1;
    if (payment.status === 'succeeded') {
      Object.assign(invoice, { status: 'paid', amountPaid: invoice.amountDue });
      subscription.status = 'active';
      subscription.nextAction = { type: 'none' };
      this.emit('invoice.paid', { kind: 'invoice', invoice: { ...invoice } });
    } else if (payment.status === 'failed') {
      invoice.nextAttemptAt = new Date(Date.now() + 3 * DAY);
      if (subscription.status !== 'incomplete') {
        subscription.status = 'pastDue';
      }
      this.emit('invoice.payment_failed', {
        kind: 'invoice',
        invoice: { ...invoice }
      });
    }
    if (subscription.status !== 'incomplete') {
      this.emitSubscription('subscription.updated', subscription);
    }
  }

  /** @internal */
  private emitSubscription(
    type: string,
    subscription: GatewaySubscription
  ): void {
    this.emit(type, {
      kind: 'subscription',
      subscription: { ...subscription }
    });
  }

  /** Records an event and delivers it to the listener after the ones before it. @internal */
  private emit(type: string, data: GatewayEventData): void {
    const event: GatewayEvent = {
      id: this.id('evt'),
      type,
      occurredAt: new Date(),
      livemode: false,
      data
    };
    this.events.push(event);
    const listener = globals[FAKE_LISTENER];
    if (listener) {
      this._delivery = this._delivery
        .then(() => listener(this.config.name, event))
        .catch(() => undefined);
    }
  }

  /** @internal */
  private signature(timestamp: number, body: Buffer): string {
    return createHmac('sha256', this.config.webhookSecret ?? DEFAULT_SECRET)
      .update(`${timestamp}.`)
      .update(body)
      .digest('hex');
  }
}

/** The days of a period of a price. */
function periodDays(price: GatewayPrice): number {
  return INTERVAL_DAYS[price.interval] * price.intervalCount;
}

function publicCheckout({ input, ...checkout }: FakeCheckout): GatewayCheckout {
  return checkout;
}

function publicSetup({ customerId, ...setup }: FakeSetup): GatewaySetup {
  return setup;
}

/** Turns the ISO dates of a parsed event back into dates. */
function reviveDates(value: unknown): unknown {
  if (typeof value === 'string') {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
      ? new Date(value)
      : value;
  }
  if (Array.isArray(value)) {
    return value.map(reviveDates);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, reviveDates(entry)])
    );
  }
  return value;
}
