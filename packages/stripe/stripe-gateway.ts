import Stripe from 'stripe';
import {
  ConfigurationError,
  createLogger,
  ErrorCode,
  HealthCheckResult,
  PaymentError
} from '@appweaver/common';
import {
  currencyExponent,
  gatewayConfigKey,
  GatewayCheckout,
  GatewayCheckoutInput,
  GatewayConfig,
  GatewayCustomer,
  GatewayCustomerInput,
  GatewayDispute,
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
  InvoiceStatus,
  PAYMENT_METADATA_KEY,
  PaymentCapability,
  PaymentGateway,
  PaymentNextAction,
  PaymentStatus,
  PlanInterval,
  SubscriptionStatus,
  TransactionStatus,
  WebhookHeaders
} from '@appweaver/payments';

const logger = createLogger('payments');

/** What is read with a payment: its charge with the fee, and the payment method paying. */
const PAYMENT_EXPAND = ['latest_charge.balance_transaction', 'payment_method'];

/** What is read with a subscription: the secret confirming the payment of its first invoice. */
const SUBSCRIPTION_EXPAND = ['latest_invoice.confirmation_secret'];

const PAYMENT_STATUSES: Record<string, PaymentStatus> = {
  requires_payment_method: 'pending',
  requires_confirmation: 'pending',
  requires_action: 'requiresAction',
  processing: 'processing',
  requires_capture: 'authorized',
  succeeded: 'succeeded',
  canceled: 'canceled'
};

const SUBSCRIPTION_STATUSES: Record<string, SubscriptionStatus> = {
  incomplete: 'incomplete',
  incomplete_expired: 'canceled',
  trialing: 'trialing',
  active: 'active',
  past_due: 'pastDue',
  unpaid: 'unpaid',
  paused: 'paused',
  canceled: 'canceled'
};

const REFUND_STATUSES: Record<string, TransactionStatus> = {
  succeeded: 'succeeded',
  failed: 'failed',
  canceled: 'canceled'
};

// An inquiry closed or prevented takes no money, like a dispute that is won
const DISPUTE_STATUSES: Record<string, TransactionStatus> = {
  won: 'won',
  warning_closed: 'won',
  prevented: 'won',
  lost: 'lost'
};

const PLAN_INTERVALS: Record<string, PlanInterval> = {
  day: 'day',
  week: 'week',
  month: 'month',
  year: 'year'
};

/**
 * The decimals of the amounts Stripe takes and returns in the currencies where they are not the ISO 4217 minor units
 * of the payments (`currencyExponent`), from the "zero-decimal currencies" and "special cases" of the Stripe
 * documentation, which could not be checked again online when this was written: ISK and UGX have no decimals but are
 * sent with two, always `00`, and MGA has two in ISO 4217 but none at Stripe.
 */
const STRIPE_EXPONENTS: Record<string, number> = { ISK: 2, UGX: 2, MGA: 0 };

type Expandable = string | { id: string } | null | undefined;

/**
 * The gateway of a Stripe account, on the official Stripe SDK: PaymentIntents confirmed by Stripe.js or charged to a
 * saved payment method, Checkout Sessions, SetupIntents, refunds, Billing subscriptions and invoices, the customer
 * portal, and the signed webhooks. A gateway of the `payments.gateways` config with the `stripe` driver, i.e.
 * `{ "stripe": { "secretKey": "sk_...", "webhookSecret": "whsec_...", "publicKey": "pk_..." } }`; several accounts
 * are several gateways, each with its `driver: 'stripe'`.
 */
export class StripeGateway extends PaymentGateway {
  public readonly capabilities: readonly PaymentCapability[] = [
    'checkout',
    'manualCapture',
    'savedMethods',
    'subscriptions',
    'portal',
    'prices'
  ];

  /** The client of the Stripe SDK, for the calls the gateway does not wrap. */
  public readonly client: Stripe;

  constructor(config: GatewayConfig) {
    super(config);
    if (!config.secretKey) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The Stripe gateway '${config.name}' needs its secret key, set ${gatewayConfigKey(config.name, 'secretKey')}`
      );
    }
    const url = config.apiUrl ? new URL(config.apiUrl) : undefined;
    this.client = new Stripe(config.secretKey, {
      ...(config.apiVersion
        ? { apiVersion: config.apiVersion as Stripe.StripeConfig['apiVersion'] }
        : {}),
      timeout: config.timeout,
      maxNetworkRetries: config.maxRetries,
      // The fetch of the runtime, traced by the telemetry and replaced by the tests
      httpClient: Stripe.createFetchHttpClient(((input, init) =>
        globalThis.fetch(input, init)) as typeof fetch),
      ...(url
        ? {
            host: url.hostname,
            port: url.port || (url.protocol === 'https:' ? 443 : 80),
            protocol: url.protocol.replace(':', '') as 'http' | 'https'
          }
        : {}),
      appInfo: {
        name: 'Appweaver',
        url: 'https://github.com/lmatosevic/appweaver'
      }
    });
  }

  public createCustomer(input: GatewayCustomerInput): Promise<GatewayCustomer> {
    return this.run('createCustomer', async () =>
      toCustomer(
        await this.client.customers.create({
          email: input.email,
          name: input.name,
          preferred_locales: input.locale ? [input.locale] : undefined,
          metadata: input.metadata
        })
      )
    );
  }

  public updateCustomer(
    customerId: string,
    input: GatewayCustomerInput
  ): Promise<GatewayCustomer> {
    return this.run('updateCustomer', async () =>
      toCustomer(
        await this.client.customers.update(customerId, {
          email: input.email,
          name: input.name,
          preferred_locales: input.locale ? [input.locale] : undefined,
          metadata: input.metadata
        })
      )
    );
  }

  public deleteCustomer(customerId: string): Promise<void> {
    return this.run('deleteCustomer', async () => {
      await this.client.customers.del(customerId);
    });
  }

  public createPayment(input: GatewayPaymentInput): Promise<GatewayPayment> {
    return this.run('createPayment', async () => {
      const saved = !!input.paymentMethodId;
      try {
        return await this.toPayment(
          await this.client.paymentIntents.create(
            {
              amount: toStripeAmount(input.amount, input.currency),
              currency: input.currency.toLowerCase(),
              capture_method: input.captureMethod,
              customer: input.customerId,
              description: input.description,
              // A card statement only takes a suffix of the descriptor of the account
              statement_descriptor_suffix: input.statementDescriptor,
              receipt_email: input.receiptEmail,
              metadata: input.metadata,
              setup_future_usage: input.savePaymentMethod
                ? 'off_session'
                : undefined,
              automatic_payment_methods: {
                enabled: true,
                // Nobody is there to follow a redirect of a payment made while the customer is away
                ...(input.offSession ? { allow_redirects: 'never' } : {})
              },
              ...(saved
                ? {
                    payment_method: input.paymentMethodId,
                    confirm: true,
                    ...(input.offSession
                      ? { off_session: true }
                      : { return_url: input.returnUrl })
                  }
                : {}),
              expand: PAYMENT_EXPAND
            },
            { idempotencyKey: input.idempotencyKey }
          )
        );
      } catch (e) {
        // A declined confirmation still created the payment: it is returned as failed, with its ID
        const declined = (e as { payment_intent?: Stripe.PaymentIntent })
          .payment_intent;
        if (e instanceof Stripe.errors.StripeCardError && declined?.id) {
          return this.toPayment(declined);
        }
        throw e;
      }
    });
  }

  public getPayment(paymentId: string): Promise<GatewayPayment> {
    return this.run('getPayment', async () =>
      this.toPayment(
        await this.client.paymentIntents.retrieve(paymentId, {
          expand: PAYMENT_EXPAND
        }),
        true
      )
    );
  }

  public capturePayment(
    paymentId: string,
    amount?: number,
    idempotencyKey?: string
  ): Promise<GatewayPayment> {
    return this.run('capturePayment', async () =>
      this.toPayment(
        await this.client.paymentIntents.capture(
          paymentId,
          {
            amount_to_capture:
              amount === undefined
                ? undefined
                : toStripeAmount(amount, await this.currencyOf(paymentId)),
            expand: PAYMENT_EXPAND
          },
          { idempotencyKey }
        )
      )
    );
  }

  public cancelPayment(paymentId: string): Promise<GatewayPayment> {
    return this.run('cancelPayment', async () =>
      this.toPayment(
        await this.client.paymentIntents.cancel(paymentId, {
          expand: PAYMENT_EXPAND
        })
      )
    );
  }

  public refundPayment(input: GatewayRefundInput): Promise<GatewayRefund> {
    return this.run('refundPayment', async () =>
      toRefund(
        await this.client.refunds.create(
          {
            payment_intent: input.paymentId,
            amount:
              input.amount === undefined
                ? undefined
                : toStripeAmount(
                    input.amount,
                    input.currency ?? (await this.currencyOf(input.paymentId))
                  ),
            metadata: {
              ...input.metadata,
              ...(input.reason ? { reason: input.reason.slice(0, 500) } : {})
            }
          },
          { idempotencyKey: input.idempotencyKey }
        ),
        input.paymentId
      )
    );
  }

  public createCheckout(input: GatewayCheckoutInput): Promise<GatewayCheckout> {
    return this.run('createCheckout', async () => {
      const subscription = input.mode === 'subscription';
      return toCheckout(
        await this.client.checkout.sessions.create(
          {
            mode: input.mode,
            success_url: input.successUrl,
            cancel_url: input.cancelUrl,
            customer: input.customerId,
            metadata: input.metadata,
            line_items: [
              subscription
                ? { price: input.priceId, quantity: input.quantity ?? 1 }
                : {
                    quantity: 1,
                    price_data: {
                      currency: (input.currency ?? 'usd').toLowerCase(),
                      unit_amount:
                        input.amount === undefined
                          ? undefined
                          : toStripeAmount(
                              input.amount,
                              input.currency ?? 'usd'
                            ),
                      product_data: { name: input.description ?? 'Payment' }
                    }
                  }
            ],
            // The customer pays in the currency of the payment, the one of its record, its refunds and its ledger:
            // a session localized by Adaptive Pricing (the dashboard setting when left out) is paid in another one
            adaptive_pricing: { enabled: false },
            ...(subscription
              ? {
                  subscription_data: {
                    metadata: input.metadata,
                    trial_period_days: input.trialDays || undefined
                  }
                }
              : {
                  payment_intent_data: {
                    capture_method: input.captureMethod,
                    description: input.description,
                    metadata: input.metadata
                  }
                })
          },
          { idempotencyKey: input.idempotencyKey }
        )
      );
    });
  }

  public getCheckout(checkoutId: string): Promise<GatewayCheckout> {
    return this.run('getCheckout', async () =>
      toCheckout(await this.client.checkout.sessions.retrieve(checkoutId))
    );
  }

  public expireCheckout(checkoutId: string): Promise<GatewayCheckout> {
    return this.run('expireCheckout', async () => {
      // Only an open session can be expired, a paid or expired one is returned as it is
      const session = await this.client.checkout.sessions.retrieve(checkoutId);
      return toCheckout(
        session.status === 'open'
          ? await this.client.checkout.sessions.expire(checkoutId)
          : session
      );
    });
  }

  public createSetup(
    customerId: string,
    idempotencyKey?: string
  ): Promise<GatewaySetup> {
    return this.run('createSetup', async () => {
      const setup = await this.client.setupIntents.create(
        {
          customer: customerId,
          usage: 'off_session',
          automatic_payment_methods: { enabled: true }
        },
        { idempotencyKey }
      );
      return {
        id: setup.id,
        status:
          setup.status === 'succeeded'
            ? 'succeeded'
            : setup.status === 'canceled'
              ? 'canceled'
              : 'pending',
        nextAction: confirmAction(setup.client_secret),
        paymentMethodId: idOf(setup.payment_method)
      };
    });
  }

  public listPaymentMethods(
    customerId: string
  ): Promise<GatewayPaymentMethod[]> {
    return this.run('listPaymentMethods', async () => {
      const methods: GatewayPaymentMethod[] = [];
      for await (const method of this.client.paymentMethods.list({
        customer: customerId,
        limit: 100
      })) {
        methods.push(toPaymentMethod(method));
      }
      return methods;
    });
  }

  public detachPaymentMethod(paymentMethodId: string): Promise<void> {
    return this.run('detachPaymentMethod', async () => {
      await this.client.paymentMethods.detach(paymentMethodId);
    });
  }

  public setDefaultPaymentMethod(
    customerId: string,
    paymentMethodId: string
  ): Promise<void> {
    return this.run('setDefaultPaymentMethod', async () => {
      await this.client.customers.update(customerId, {
        invoice_settings: { default_payment_method: paymentMethodId }
      });
    });
  }

  public createSubscription(
    input: GatewaySubscriptionInput
  ): Promise<GatewaySubscription> {
    return this.run('createSubscription', async () =>
      toSubscription(
        await this.client.subscriptions.create(
          {
            customer: input.customerId,
            items: [{ price: input.priceId, quantity: input.quantity ?? 1 }],
            trial_period_days: input.trialDays || undefined,
            default_payment_method: input.paymentMethodId,
            // The first invoice is charged at once: a refused or unconfirmed payment leaves it incomplete
            payment_behavior: 'allow_incomplete',
            payment_settings: {
              save_default_payment_method: 'on_subscription'
            },
            metadata: input.metadata,
            expand: SUBSCRIPTION_EXPAND
          },
          { idempotencyKey: input.idempotencyKey }
        )
      )
    );
  }

  public getSubscription(subscriptionId: string): Promise<GatewaySubscription> {
    return this.run('getSubscription', async () =>
      toSubscription(
        await this.client.subscriptions.retrieve(subscriptionId, {
          expand: SUBSCRIPTION_EXPAND
        })
      )
    );
  }

  public updateSubscription(
    subscriptionId: string,
    update: GatewaySubscriptionUpdate
  ): Promise<GatewaySubscription> {
    return this.run('updateSubscription', async () => {
      const changesItem =
        update.priceId !== undefined || update.quantity !== undefined;
      const item = changesItem
        ? (await this.client.subscriptions.retrieve(subscriptionId)).items
            .data[0]
        : undefined;
      return toSubscription(
        await this.client.subscriptions.update(subscriptionId, {
          ...(item
            ? {
                items: [
                  {
                    id: item.id,
                    price: update.priceId,
                    quantity: update.quantity
                  }
                ],
                proration_behavior:
                  update.prorate === false ? 'none' : 'create_prorations'
              }
            : {}),
          cancel_at_period_end: update.cancelAtPeriodEnd,
          default_payment_method: update.paymentMethodId,
          metadata: update.metadata,
          expand: SUBSCRIPTION_EXPAND
        })
      );
    });
  }

  public cancelSubscription(
    subscriptionId: string
  ): Promise<GatewaySubscription> {
    return this.run('cancelSubscription', async () =>
      toSubscription(await this.client.subscriptions.cancel(subscriptionId))
    );
  }

  public getInvoice(invoiceId: string): Promise<GatewayInvoice> {
    return this.run('getInvoice', async () =>
      toInvoice(
        await this.client.invoices.retrieve(invoiceId, {
          expand: ['payments']
        })
      )
    );
  }

  public listPrices(): Promise<GatewayPrice[]> {
    return this.run('listPrices', async () => {
      const prices: GatewayPrice[] = [];
      for await (const price of this.client.prices.list({
        type: 'recurring',
        limit: 100,
        expand: ['data.product']
      })) {
        const { recurring, product } = price;
        const interval = PLAN_INTERVALS[recurring?.interval ?? ''];
        if (price.unit_amount === null || !recurring || !interval) {
          continue;
        }
        prices.push({
          id: price.id,
          amount: fromStripeAmount(price.unit_amount, price.currency),
          currency: price.currency.toUpperCase(),
          interval,
          intervalCount: recurring.interval_count,
          active: price.active,
          key: price.lookup_key ?? undefined,
          name:
            price.nickname ??
            (typeof product === 'object' && 'name' in product
              ? product.name
              : undefined),
          trialDays: recurring.trial_period_days ?? undefined
        });
      }
      return prices;
    });
  }

  public createPortalSession(
    customerId: string,
    returnUrl: string
  ): Promise<{ url: string }> {
    return this.run('createPortalSession', async () => {
      const session = await this.client.billingPortal.sessions.create({
        customer: customerId,
        return_url: returnUrl
      });
      return { url: session.url };
    });
  }

  public async verifyWebhook(
    body: Buffer,
    headers: WebhookHeaders,
    tolerance: number
  ): Promise<GatewayEvent> {
    const { name, webhookSecret } = this.config;
    const signature = [headers['stripe-signature']].flat()[0];
    if (!webhookSecret) {
      logger.error(
        { gateway: name },
        `Webhook refused, set ${gatewayConfigKey(name, 'webhookSecret')}`
      );
      throw invalidWebhook(name, 'No webhook secret is configured');
    }
    if (!signature) {
      throw invalidWebhook(name, 'The Stripe-Signature header is missing');
    }
    let event: Stripe.Event;
    try {
      event = await this.client.webhooks.constructEventAsync(
        body,
        signature,
        webhookSecret,
        Math.max(1, Math.round(tolerance / 1000))
      );
    } catch (e) {
      throw invalidWebhook(name, (e as Error).message);
    }
    return {
      id: event.id,
      type: event.type,
      occurredAt: new Date(event.created * 1000),
      livemode: event.livemode,
      // An event of a connected account (Connect) is about objects of another account, never the ones of the gateway
      data: event.account ? { kind: 'ignored' } : await this.eventData(event)
    };
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    try {
      await this.client.balance.retrieve();
      return { success: true };
    } catch (e) {
      return { success: false, message: (e as Error).message };
    }
  }

  /** @internal */
  private async eventData(event: Stripe.Event): Promise<GatewayEventData> {
    switch (event.type) {
      case 'payment_intent.succeeded':
      case 'payment_intent.payment_failed':
      case 'payment_intent.canceled':
      case 'payment_intent.processing':
      case 'payment_intent.requires_action':
      case 'payment_intent.amount_capturable_updated':
        return {
          kind: 'payment',
          payment: await this.toPayment(event.data.object)
        };
      case 'refund.created':
      case 'refund.updated':
      case 'refund.failed': {
        const paymentId = idOf(event.data.object.payment_intent);
        return paymentId
          ? { kind: 'refund', refund: toRefund(event.data.object, paymentId) }
          : { kind: 'ignored' };
      }
      case 'charge.dispute.created':
      case 'charge.dispute.updated':
      case 'charge.dispute.closed':
      case 'charge.dispute.funds_withdrawn':
      case 'charge.dispute.funds_reinstated': {
        const dispute = toDispute(event.data.object);
        return dispute ? { kind: 'dispute', dispute } : { kind: 'ignored' };
      }
      case 'payment_method.attached':
      case 'payment_method.updated':
      case 'payment_method.automatically_updated':
        return {
          kind: 'paymentMethod',
          paymentMethod: toPaymentMethod(event.data.object)
        };
      case 'payment_method.detached':
        return {
          kind: 'paymentMethod',
          paymentMethod: toPaymentMethod(event.data.object),
          detached: true
        };
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed':
        return {
          kind: 'subscription',
          subscription: toSubscription(event.data.object)
        };
      case 'customer.subscription.trial_will_end':
        return {
          kind: 'subscription',
          subscription: toSubscription(event.data.object),
          trialWillEnd: true
        };
      case 'invoice.finalized':
      case 'invoice.paid':
      case 'invoice.payment_failed':
      case 'invoice.voided':
      case 'invoice.marked_uncollectible': {
        const invoice = toInvoice(event.data.object);
        return invoice.customerId
          ? { kind: 'invoice', invoice }
          : { kind: 'ignored' };
      }
      case 'checkout.session.completed':
      case 'checkout.session.expired':
      case 'checkout.session.async_payment_succeeded':
      case 'checkout.session.async_payment_failed':
        return { kind: 'checkout', checkout: toCheckout(event.data.object) };
      case 'customer.deleted':
        return {
          kind: 'customer',
          customerId: event.data.object.id,
          deleted: true
        };
      default:
        return { kind: 'ignored' };
    }
  }

  /**
   * Normalizes a PaymentIntent. A payment the application did not create is the one of an invoice, whose
   * subscription is read with it.
   *
   * @internal
   */
  private async toPayment(
    intent: Stripe.PaymentIntent,
    withInvoice: boolean = false
  ): Promise<GatewayPayment> {
    const charge =
      typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
    const method =
      typeof intent.payment_method === 'object' ? intent.payment_method : null;
    const error = intent.last_payment_error;
    const failed = intent.status === 'requires_payment_method' && !!error;
    const status: PaymentStatus = failed
      ? 'failed'
      : (PAYMENT_STATUSES[intent.status] ?? 'pending');
    const customerId = idOf(intent.customer);
    const transaction = charge?.balance_transaction;

    const { currency } = intent;
    const payment: GatewayPayment = {
      id: intent.id,
      status,
      amount: fromStripeAmount(intent.amount, currency),
      currency: currency.toUpperCase(),
      amountCaptured: fromStripeAmount(intent.amount_received, currency),
      amountRefunded: fromStripeAmount(charge?.amount_refunded ?? 0, currency),
      livemode: intent.livemode,
      nextAction: paymentAction(intent, status),
      metadata: intent.metadata ?? {},
      customerId,
      paymentMethodId: idOf(intent.payment_method),
      paymentMethod: method
        ? { ...toPaymentMethod(method), customerId: idOf(method.customer) }
        : undefined,
      chargeId: idOf(intent.latest_charge),
      fee:
        transaction && typeof transaction === 'object'
          ? fromStripeAmount(transaction.fee, transaction.currency)
          : undefined,
      failureCode: failed ? (error?.decline_code ?? error?.code) : undefined,
      failureMessage: failed ? error?.message : undefined,
      receiptUrl: charge?.receipt_url ?? undefined
    };

    if (withInvoice && customerId && !payment.metadata[PAYMENT_METADATA_KEY]) {
      const { data } = await this.client.invoicePayments.list({
        payment: { type: 'payment_intent', payment_intent: intent.id },
        limit: 1,
        expand: ['data.invoice']
      });
      const invoice = data[0]?.invoice;
      if (invoice && typeof invoice === 'object' && !invoice.deleted) {
        payment.invoiceId = invoice.id;
        payment.subscriptionId = idOf(
          invoice.parent?.subscription_details?.subscription
        );
      }
    }
    return payment;
  }

  /** Reads the currency of a PaymentIntent, which an amount sent about it is counted in. @internal */
  private async currencyOf(paymentId: string): Promise<string> {
    return (await this.client.paymentIntents.retrieve(paymentId)).currency;
  }

  /** Runs a call of the SDK, its errors turned into the ones of the payments. @internal */
  private async run<T>(operation: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      throw this.toError(e, operation);
    }
  }

  /** @internal */
  private toError(error: unknown, operation: string): unknown {
    const { errors } = Stripe;
    if (!(error instanceof errors.StripeError)) {
      return error;
    }
    const details = {
      gateway: this.config.name,
      operation,
      status: error.statusCode,
      providerCode: error.code ?? error.type
    };
    const options = { cause: error };
    if (error instanceof errors.StripeCardError) {
      return new PaymentError(
        ErrorCode.PaymentDeclined,
        error.message,
        { ...details, declineCode: error.decline_code },
        options
      );
    }
    if (
      error instanceof errors.StripeInvalidRequestError ||
      error instanceof errors.StripeIdempotencyError
    ) {
      return new PaymentError(
        ErrorCode.PaymentRequestInvalid,
        `Stripe rejected the request: ${error.message}`,
        { ...details, param: error.param },
        options
      );
    }
    const unavailable =
      error instanceof errors.StripeRateLimitError ||
      error instanceof errors.StripeConnectionError ||
      (error.statusCode ?? 0) >= 500;
    return new PaymentError(
      unavailable
        ? ErrorCode.PaymentGatewayUnavailable
        : ErrorCode.PaymentGatewayFailed,
      `Stripe ${operation} failed: ${error.message}`,
      details,
      options
    );
  }
}

function idOf(value: Expandable): string | undefined {
  return typeof value === 'string' ? value : (value?.id ?? undefined);
}

/** The power of ten between the ISO 4217 minor units of an amount and the ones of Stripe, i.e. `2` for ISK. */
function stripeShift(currency: string): number {
  const code = currency.toUpperCase();
  return code in STRIPE_EXPONENTS
    ? STRIPE_EXPONENTS[code] - currencyExponent(code)
    : 0;
}

/**
 * Converts an amount in the ISO 4217 minor units of the payments to the ones of Stripe.
 *
 * @throws {PaymentError} `PAYMENT_AMOUNT_INVALID` for an amount Stripe cannot count, i.e. MGA with a fractional part.
 */
function toStripeAmount(amount: number, currency: string): number {
  const shift = stripeShift(currency);
  if (shift >= 0) {
    return amount * 10 ** shift;
  }
  if (amount % 10 ** -shift !== 0) {
    const code = currency.toUpperCase();
    throw new PaymentError(
      ErrorCode.PaymentAmountInvalid,
      `Stripe takes ${code} amounts without decimals, not ${amount / 10 ** currencyExponent(code)} ${code}`,
      { amount, currency: code }
    );
  }
  return amount / 10 ** -shift;
}

/** Converts an amount of Stripe to the ISO 4217 minor units of the payments. */
function fromStripeAmount(amount: number, currency: string): number {
  const shift = stripeShift(currency);
  return shift >= 0 ? Math.round(amount / 10 ** shift) : amount * 10 ** -shift;
}

function toDate(seconds: number | null | undefined): Date | undefined {
  return seconds ? new Date(seconds * 1000) : undefined;
}

function confirmAction(secret: string | null | undefined): PaymentNextAction {
  return secret ? { type: 'confirm', clientSecret: secret } : { type: 'none' };
}

/** What the client does with a PaymentIntent: follow the redirect of its bank, or confirm it with Stripe.js. */
function paymentAction(
  intent: Stripe.PaymentIntent,
  status: PaymentStatus
): PaymentNextAction {
  const redirect = intent.next_action?.redirect_to_url?.url;
  if (status === 'requiresAction' && redirect) {
    return { type: 'redirect', url: redirect };
  }
  return ['pending', 'requiresAction', 'failed'].includes(status)
    ? confirmAction(intent.client_secret)
    : { type: 'none' };
}

function invalidWebhook(gateway: string, reason: string): PaymentError {
  return new PaymentError(
    ErrorCode.PaymentWebhookInvalid,
    `Invalid Stripe webhook: ${reason}`,
    { gateway, reason }
  );
}

function toCustomer(customer: Stripe.Customer): GatewayCustomer {
  return {
    id: customer.id,
    email: customer.email ?? undefined,
    name: customer.name ?? undefined
  };
}

function toPaymentMethod(method: Stripe.PaymentMethod): GatewayPaymentMethod {
  const { card } = method;
  return {
    id: method.id,
    type: method.type,
    customerId: idOf(method.customer),
    brand: card?.brand,
    last4: card?.last4,
    expMonth: card?.exp_month,
    expYear: card?.exp_year,
    fingerprint: card?.fingerprint ?? undefined,
    country: card?.country ?? undefined
  };
}

function toRefund(refund: Stripe.Refund, paymentId: string): GatewayRefund {
  return {
    id: refund.id,
    paymentId,
    amount: fromStripeAmount(refund.amount, refund.currency),
    currency: refund.currency.toUpperCase(),
    status: REFUND_STATUSES[refund.status ?? ''] ?? 'pending',
    reason: refund.metadata?.reason ?? refund.reason ?? undefined,
    failureReason: refund.failure_reason
  };
}

function toDispute(dispute: Stripe.Dispute): GatewayDispute | undefined {
  const paymentId = idOf(dispute.payment_intent);
  return paymentId
    ? {
        id: dispute.id,
        paymentId,
        amount: fromStripeAmount(dispute.amount, dispute.currency),
        currency: dispute.currency.toUpperCase(),
        status: DISPUTE_STATUSES[dispute.status] ?? 'pending',
        reason: dispute.reason
      }
    : undefined;
}

function toCheckout(session: Stripe.Checkout.Session): GatewayCheckout {
  return {
    id: session.id,
    status:
      session.status === 'complete'
        ? 'complete'
        : session.status === 'expired'
          ? 'expired'
          : 'open',
    url: session.url ?? undefined,
    customerId: idOf(session.customer),
    paymentId: idOf(session.payment_intent),
    subscriptionId: idOf(session.subscription),
    metadata: session.metadata ?? undefined
  };
}

function toSubscription(
  subscription: Stripe.Subscription
): GatewaySubscription {
  const item = subscription.items.data[0];
  const invoice =
    typeof subscription.latest_invoice === 'object'
      ? subscription.latest_invoice
      : null;
  const status = SUBSCRIPTION_STATUSES[subscription.status] ?? 'incomplete';
  return {
    id: subscription.id,
    status,
    customerId: idOf(subscription.customer) ?? '',
    priceId: item?.price.id ?? '',
    quantity: item?.quantity ?? 1,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    livemode: subscription.livemode,
    nextAction:
      status === 'incomplete'
        ? confirmAction(invoice?.confirmation_secret?.client_secret)
        : { type: 'none' },
    metadata: subscription.metadata ?? {},
    currentPeriodStart: toDate(item?.current_period_start),
    currentPeriodEnd: toDate(item?.current_period_end),
    trialEnd: toDate(subscription.trial_end),
    canceledAt: toDate(subscription.canceled_at),
    endedAt: toDate(subscription.ended_at),
    latestInvoiceId: idOf(subscription.latest_invoice)
  };
}

function toInvoice(invoice: Stripe.Invoice): GatewayInvoice {
  const payment = invoice.payments?.data.find(
    (entry) => entry.payment.payment_intent
  );
  const status = invoice.status as InvoiceStatus | null;
  return {
    id: invoice.id,
    status: status ?? 'draft',
    customerId: idOf(invoice.customer) ?? '',
    amountDue: fromStripeAmount(invoice.amount_due, invoice.currency),
    amountPaid: fromStripeAmount(invoice.amount_paid, invoice.currency),
    currency: invoice.currency.toUpperCase(),
    attemptCount: invoice.attempt_count,
    livemode: invoice.livemode,
    subscriptionId: idOf(invoice.parent?.subscription_details?.subscription),
    paymentId: idOf(payment?.payment.payment_intent),
    number: invoice.number ?? undefined,
    periodStart: toDate(invoice.period_start),
    periodEnd: toDate(invoice.period_end),
    nextAttemptAt: toDate(invoice.next_payment_attempt),
    hostedUrl: invoice.hosted_invoice_url ?? undefined,
    pdfUrl: invoice.invoice_pdf ?? undefined
  };
}
