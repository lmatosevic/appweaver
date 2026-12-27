import {
  appConfig,
  ConfigurationError,
  createLogger,
  ErrorCode,
  HEALTH_CHECK,
  HealthCheckConfig,
  HealthCheckResult,
  IHealthCheck,
  isAppweaverError,
  LIFECYCLE,
  Memory,
  OnInit,
  PaymentError
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { paymentsConfig } from '../config';
import { gatewayRegistry, GatewaySelection } from '../gateway/gateway-registry';
import { PaymentGateway } from '../gateway/payment-gateway';
import {
  CaptureMethod,
  GatewayPayment,
  PaymentCapability,
  PaymentCustomerRecord,
  PaymentMetadata,
  PaymentMethodRecord,
  PaymentNextAction,
  PaymentRecord,
  PaymentTransactionRecord
} from '../types';
import { normalizeCurrency, validateAmount } from '../utils/money-util';
import { isFinalStatus, OPEN_STATUSES } from '../utils/status-util';
import { traceGatewayCall } from '../utils/telemetry';
import { PaymentEvents } from './payment-events';
import { isUniqueViolation, PaymentStore } from './payment-store';
import {
  AMOUNT_MISMATCH,
  PAYMENT_METADATA_KEY,
  PaymentSync
} from './payment-sync';

const logger = createLogger('payments');

/** Who pays: the user of the application, with what the gateway knows them by. */
export type PaymentCustomerInput = Omit<GatewaySelection, 'userId'> & {
  /** The ID of the user, stored as text */
  userId: string | number;
  email?: string;
  name?: string;
  locale?: string;
};

export type CreatePaymentInput = Omit<GatewaySelection, 'userId'> & {
  /** The amount in the minor units of the currency, i.e. `1999` for 19.99 USD */
  amount: number;
  /** The ISO 4217 code of the currency. Default: `payments.currency`. */
  currency?: string;
  /** The user paying, whose customer of the gateway is created on their first payment */
  userId?: string | number;
  email?: string;
  name?: string;
  locale?: string;
  /** The ID of a saved payment method of the user to charge at once, without the client */
  paymentMethodId?: string;
  /** Charge the saved method while the user is away, i.e. from a job */
  offSession?: boolean;
  /** Save the payment method of the payment for later ones */
  savePaymentMethod?: boolean;
  /** `manual` only authorizes the amount, taken later with `capturePayment`. Default: `automatic`. */
  captureMethod?: CaptureMethod;
  description?: string;
  /** The text on the statement of the customer */
  statementDescriptor?: string;
  /** What the payment is for in the application, i.e. the ID of an order */
  reference?: string;
  /** The kind of the reference, i.e. `order` */
  referenceType?: string;
  /** A key of the caller: a second call with it returns the payment of the first one */
  idempotencyKey?: string;
  /** Where the gateway sends the customer back after a redirect, i.e. of their bank */
  returnUrl?: string;
  metadata?: PaymentMetadata;
};

export type CreateCheckoutInput = Omit<
  CreatePaymentInput,
  'paymentMethodId' | 'offSession' | 'savePaymentMethod' | 'returnUrl'
> & {
  /** Where the customer lands once they paid. Default: the return route, redirecting to `payments.successUrl`. */
  successUrl?: string;
  /** Where the customer lands when leaving the page unpaid. Default: `payments.cancelUrl`. */
  cancelUrl?: string;
};

/** A payment with what its client does next: nothing, confirm it, or follow a redirect. */
export type PaymentResult = {
  payment: PaymentRecord;
  nextAction: PaymentNextAction;
};

export type RefundInput = {
  /** The amount in minor units. Default: what is left of the payment. */
  amount?: number;
  reason?: string;
  /** A key of the caller: a second call with it refunds nothing more */
  idempotencyKey?: string;
};

/**
 * Takes the payments of the gateways of the `payments` config: one-time payments confirmed by the client or charged
 * to a saved payment method, hosted checkout pages, authorizations captured later, cancellations and refunds. A
 * card never reaches the application: the client confirms a payment with the library of the gateway, or on its page.
 * The records only move with what the gateway reports, here and in its webhooks, and every change is announced to
 * the handlers of `onPaymentEvent`.
 *
 * @example
 * const payments = inject(PaymentsService);
 * const { payment, nextAction } = await payments.createPayment({
 *   amount: 1999,
 *   currency: 'EUR',
 *   userId: user.id,
 *   email: user.email,
 *   reference: order.id
 * });
 */
export class PaymentsService implements OnInit, IHealthCheck {
  static [LIFECYCLE] = true;
  static [HEALTH_CHECK] = true;

  /** @internal */
  private readonly _store = new PaymentStore();
  /** @internal */
  private readonly _sync = new PaymentSync(this._store);
  /** @internal */
  private readonly _registry = gatewayRegistry();
  /** @internal */
  private readonly _events = inject(PaymentEvents);

  /**
   * Checks the gateways of the config.
   *
   * @throws {ConfigurationError} `CONFIGURATION_INVALID` for a default gateway that is not configured.
   */
  public onInit(): void {
    const errors = this._registry.validate();
    if (errors.length) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        errors.join('; ')
      );
    }
    logger.debug({ gateways: this._registry.names() }, 'Payments ready');
  }

  public async checkHealth(): Promise<HealthCheckResult> {
    for (const name of paymentsConfig.HEALTH_CHECK_GATEWAYS) {
      const result = await (await this._registry.gateway(name)).checkHealth();
      if (!result.success) {
        return { ...result, message: `${name}: ${result.message ?? 'failed'}` };
      }
    }
    return { success: true };
  }

  public checkHealthConfig(): HealthCheckConfig {
    return { name: 'payments' };
  }

  /**
   * Returns the names of the gateways.
   *
   * @return {string[]} The configured gateways, and the `fake` one outside of production.
   */
  public gateways(): string[] {
    return this._registry.names();
  }

  /**
   * Selects the gateway of a payment: the one named, otherwise by the country and the currency.
   *
   * @param {GatewaySelection} [selection] - The name of the gateway, or the country and currency of the payment.
   * @return {string} The name of the gateway.
   * @throws {PaymentError} `PAYMENT_GATEWAY_UNKNOWN` for a gateway that is not configured.
   */
  public selectGateway(selection?: GatewaySelection): string {
    return this._registry.select(selection);
  }

  /**
   * Returns the driver of a gateway, for the calls the service does not wrap.
   *
   * @param {string} [name] - The name of the gateway. Default: the default one.
   * @return {Promise<PaymentGateway>} The driver.
   */
  public gateway(name?: string): Promise<PaymentGateway> {
    return this._registry.gateway(name ?? this._registry.defaultName());
  }

  /**
   * Returns the public key the clients of a gateway confirm the payments with.
   *
   * @param {string} [name] - The name of the gateway. Default: the default one.
   * @return {string | undefined} The key, `undefined` when none is configured.
   */
  public publicKey(name?: string): string | undefined {
    return this._registry.config(name ?? this._registry.defaultName())
      .publicKey;
  }

  /**
   * Finds the customer of a user at a gateway.
   *
   * @param {string | number} userId - The ID of the user.
   * @param {string} [gateway] - The name of the gateway. Default: the default one.
   * @return {Promise<PaymentCustomerRecord | null>} The customer, `null` before the first payment of the user.
   */
  public findCustomer(
    userId: string | number,
    gateway?: string
  ): Promise<PaymentCustomerRecord | null> {
    return this._store.customers.find({
      userId: String(userId),
      provider: gateway ?? this._registry.defaultName(),
      deletedAtProvider: null
    });
  }

  /**
   * Returns the customer of a user at a gateway, created there on the first call. A changed email, name or locale
   * is sent to the gateway.
   *
   * @param {PaymentCustomerInput} input - The user, and the gateway or the country and currency selecting it.
   * @return {Promise<PaymentCustomerRecord>} The customer.
   */
  public async ensureCustomer(
    input: PaymentCustomerInput
  ): Promise<PaymentCustomerRecord> {
    const userId = String(input.userId);
    const provider = this._registry.select({ ...input, userId });
    const details = {
      email: input.email,
      name: input.name,
      locale: input.locale
    };
    const where = { userId, provider, deletedAtProvider: null };

    // Two calls of a new user would otherwise create two customers at the gateway
    const lock = await inject(Memory, false)?.lock(
      `payments:customer:${provider}:${userId}`,
      { expireMs: 30_000, retryCount: 60, retryDelay: 250 }
    );
    try {
      const existing = await this._store.customers.find(where);
      if (!existing) {
        const customer = await this.call(
          provider,
          'createCustomer',
          (gateway) =>
            gateway.createCustomer({ ...details, metadata: { userId } })
        );
        return await this._store.customers.create({
          provider,
          providerCustomerId: customer.id,
          userId,
          email: details.email ?? null,
          name: details.name ?? null,
          locale: details.locale ?? null
        });
      }
      const changed = (['email', 'name', 'locale'] as const).filter(
        (key) => details[key] && details[key] !== existing[key]
      );
      if (!changed.length) {
        return existing;
      }
      await this.call(provider, 'updateCustomer', (gateway) =>
        gateway.updateCustomer(existing.providerCustomerId, details)
      );
      return await this._store.customers.update(
        existing.id,
        Object.fromEntries(changed.map((key) => [key, details[key]]))
      );
    } finally {
      await lock?.release();
    }
  }

  /**
   * Creates a payment. With a saved payment method it is charged at once; without one the client confirms it with
   * the `clientSecret` of the next action, in the card form of the gateway. The result of a confirmation arrives in
   * a webhook, announced as `payment.succeeded` or `payment.failed`.
   *
   * @param {CreatePaymentInput} input - The amount, who pays, and what for.
   * @return {Promise<PaymentResult>} The payment and what its client does next.
   * @throws {PaymentError} `PAYMENT_AMOUNT_INVALID`, `PAYMENT_CURRENCY_UNSUPPORTED`, `PAYMENT_METHOD_NOT_FOUND`,
   * `PAYMENT_DECLINED` for a refused saved method, or the error of the gateway.
   */
  public async createPayment(
    input: CreatePaymentInput
  ): Promise<PaymentResult> {
    const currency = this.currency(input);
    const existing = await this.findByKey(input, currency, 'createPayment');
    if (existing && !isUnsent(existing)) {
      return this.resume(existing);
    }
    validateAmount(input.amount, currency);
    const provider =
      existing?.provider ??
      this._registry.select({
        ...input,
        currency,
        userId: toId(input.userId)
      });
    const customer = await this.customerOf(input, provider);
    const method = input.paymentMethodId
      ? await this.methodOf(input.paymentMethodId, customer)
      : null;
    const captureMethod = input.captureMethod ?? 'automatic';
    if (captureMethod === 'manual') {
      await this.require(provider, 'manualCapture');
    }

    const created =
      existing ??
      (await this.createRecord(input, {
        provider,
        currency,
        captureMethod,
        customerId: customer?.id ?? null,
        paymentMethodId: method?.id ?? null
      }));
    if (!isUnsent(created)) {
      return this.resume(created);
    }
    const record = resendable(created);

    let payment: GatewayPayment;
    try {
      payment = await this.call(provider, 'createPayment', (gateway) =>
        gateway.createPayment({
          amount: input.amount,
          currency,
          captureMethod,
          idempotencyKey: `payment-${record.id}`,
          customerId: customer?.providerCustomerId,
          paymentMethodId: method?.providerPaymentMethodId,
          offSession: input.offSession,
          savePaymentMethod: input.savePaymentMethod,
          description: input.description,
          statementDescriptor: input.statementDescriptor,
          returnUrl: input.returnUrl ?? this.returnUrl(record.id),
          metadata: this.metadata(input, record)
        })
      );
    } catch (e) {
      if (isAppweaverError(e) && e.is(ErrorCode.PaymentDeclined)) {
        await this.decline(
          record,
          e as PaymentError<ErrorCode.PaymentDeclined>
        );
      }
      throw e;
    }
    const result = await this.applied(provider, payment, record.id);
    if (result.payment.status === 'failed') {
      throw new PaymentError(
        ErrorCode.PaymentDeclined,
        result.payment.failureMessage ?? 'The payment was declined',
        {
          gateway: provider,
          operation: 'createPayment',
          declineCode: result.payment.failureCode ?? undefined
        }
      );
    }
    return result;
  }

  /**
   * Creates a payment paid on a hosted page of the gateway, where the customer is sent with the `redirect` of the
   * next action. They come back to the return route, which reads the payment from the gateway and redirects to
   * `payments.successUrl` with its `paymentId` and `status`.
   *
   * @param {CreateCheckoutInput} input - The amount, who pays, and what for.
   * @return {Promise<PaymentResult>} The payment and the redirect to its page.
   * @throws {PaymentError} `PAYMENT_CAPABILITY_UNSUPPORTED` for a gateway without hosted pages, and the errors of
   * {@link createPayment}.
   */
  public async createCheckout(
    input: CreateCheckoutInput
  ): Promise<PaymentResult> {
    const currency = this.currency(input);
    const existing = await this.findByKey(input, currency, 'createCheckout');
    if (existing && !isUnsent(existing)) {
      return this.resume(existing);
    }
    validateAmount(input.amount, currency);
    const provider =
      existing?.provider ??
      this._registry.select({
        ...input,
        currency,
        userId: toId(input.userId)
      });
    await this.require(provider, 'checkout');
    const captureMethod = input.captureMethod ?? 'automatic';
    const customer = await this.customerOf(input, provider);
    const created =
      existing ??
      (await this.createRecord(input, {
        provider,
        currency,
        captureMethod,
        customerId: customer?.id ?? null,
        paymentMethodId: null
      }));
    if (!isUnsent(created)) {
      return this.resume(created);
    }
    const record = resendable(created);

    const checkout = await this.call(provider, 'createCheckout', (gateway) =>
      gateway.createCheckout({
        mode: 'payment',
        amount: input.amount,
        currency,
        captureMethod,
        idempotencyKey: `checkout-${record.id}`,
        customerId: customer?.providerCustomerId,
        description: input.description,
        locale: input.locale,
        successUrl: input.successUrl ?? this.returnUrl(record.id),
        cancelUrl:
          input.cancelUrl ??
          paymentsConfig.CANCEL_URL ??
          this.returnUrl(record.id),
        metadata: this.metadata(input, record)
      })
    );
    const payment = await this._store.payments.update(record.id, {
      providerCheckoutId: checkout.id,
      providerPaymentId: checkout.paymentId ?? null
    });
    return {
      payment,
      nextAction: checkout.url
        ? { type: 'redirect', url: checkout.url }
        : { type: 'none' }
    };
  }

  /**
   * Returns a payment.
   *
   * @param {string} id - The ID of the payment.
   * @return {Promise<PaymentRecord>} The payment.
   * @throws {PaymentError} `PAYMENT_NOT_FOUND` for an unknown payment.
   */
  public async getPayment(id: string): Promise<PaymentRecord> {
    const payment = await this._store.payments.findById(id);
    if (!payment) {
      throw new PaymentError(
        ErrorCode.PaymentNotFound,
        `No payment '${id}' found`,
        { id }
      );
    }
    return payment;
  }

  /**
   * Finds the payments of what the application sells, the newest first.
   *
   * @param {string} reference - The reference of the payments, i.e. the ID of an order.
   * @param {string} [referenceType] - The kind of the reference.
   * @return {Promise<PaymentRecord[]>} The payments.
   */
  public findPayments(
    reference: string,
    referenceType?: string
  ): Promise<PaymentRecord[]> {
    return this._store.payments.list(
      { reference, ...(referenceType ? { referenceType } : {}) },
      { orderBy: { createdAt: 'desc' } }
    );
  }

  /**
   * Returns the ledger of a payment: its authorization, charge, capture, refunds and disputes, the oldest first.
   *
   * @param {string} id - The ID of the payment.
   * @return {Promise<PaymentTransactionRecord[]>} The entries.
   */
  public listTransactions(id: string): Promise<PaymentTransactionRecord[]> {
    return this._store.transactions.list(
      { paymentId: id },
      { orderBy: { occurredAt: 'asc' } }
    );
  }

  /**
   * Reads a payment from its gateway and applies its state, i.e. when the customer comes back from its page before
   * the webhook arrives. A payment of a hosted page that is not paid yet is found through its checkout.
   *
   * @param {string} id - The ID of the payment.
   * @return {Promise<PaymentResult>} The payment and what its client does next.
   * @throws {PaymentError} `PAYMENT_NOT_FOUND` for an unknown payment.
   */
  public async syncPayment(id: string): Promise<PaymentResult> {
    return this.resume(await this.getPayment(id));
  }

  /**
   * Takes the money of an authorized payment.
   *
   * @param {string} id - The ID of the payment.
   * @param {number} [amount] - A part of the authorized amount, in minor units, the rest released. Default: all.
   * @return {Promise<PaymentRecord>} The payment.
   * @throws {PaymentError} `PAYMENT_NOT_FOUND`, `PAYMENT_INVALID_STATE` for a payment that is not authorized,
   * `PAYMENT_AMOUNT_INVALID` for an amount above the authorized one.
   */
  public async capturePayment(
    id: string,
    amount?: number
  ): Promise<PaymentRecord> {
    const record = await this.getPayment(id);
    if (record.status !== 'authorized' || !record.providerPaymentId) {
      throw invalidState(record, 'capture');
    }
    if (amount !== undefined) {
      validateAmount(amount, record.currency);
      if (amount > record.amount) {
        throw new PaymentError(
          ErrorCode.PaymentAmountInvalid,
          `The amount to capture is above the authorized ${record.amount}`,
          { amount, currency: record.currency }
        );
      }
    }
    const payment = await this.call(
      record.provider,
      'capturePayment',
      (gateway) =>
        gateway.capturePayment(
          record.providerPaymentId!,
          amount,
          `capture-${record.id}`
        )
    );
    return (await this.applied(record.provider, payment, record.id)).payment;
  }

  /**
   * Cancels a payment that is not paid, releasing its authorization. The hosted page of a payment is closed at the
   * gateway first, so it cannot be paid once its payment is canceled. A payment held for an amount mismatch whose
   * gateway took the money gets back what is left of it in a refund.
   *
   * @param {string} id - The ID of the payment.
   * @return {Promise<PaymentRecord>} The payment.
   * @throws {PaymentError} `PAYMENT_NOT_FOUND`, `PAYMENT_INVALID_STATE` for a paid or canceled payment, also one
   * paid on its hosted page in the meantime.
   */
  public async cancelPayment(id: string): Promise<PaymentRecord> {
    let record = await this.getPayment(id);
    if (isFinalStatus(record.status)) {
      throw invalidState(record, 'cancel');
    }
    if (isHeld(record)) {
      const taken = await this.gatewayPayment(record);
      if (taken.status === 'succeeded') {
        const left = await this.refundable(record, taken);
        if (left.refundable > 0) {
          await this.refund(record, {}, left);
        }
        return this.markCanceled(record);
      }
    }
    if (!record.providerPaymentId && record.providerCheckoutId) {
      record = await this.closeCheckout(record);
      if (record.status === 'canceled') {
        return record;
      }
      if (isFinalStatus(record.status)) {
        throw invalidState(record, 'cancel');
      }
    }
    if (!record.providerPaymentId) {
      // Never reached the gateway, or waited on a hosted page that is closed now
      return this.markCanceled(record);
    }
    const payment = await this.call(
      record.provider,
      'cancelPayment',
      (gateway) => gateway.cancelPayment(record.providerPaymentId!)
    );
    return (await this.applied(record.provider, payment, record.id)).payment;
  }

  /**
   * Refunds a paid payment, all of it or a part. A payment held for an amount mismatch is refunded from what its
   * gateway took, in the currency it took it in, and stays held: `acceptPayment` or `cancelPayment` settles it.
   *
   * @param {string} id - The ID of the payment.
   * @param {RefundInput} [input] - The amount, the reason and the idempotency key of the refund.
   * @return {Promise<PaymentTransactionRecord>} The ledger entry of the refund.
   * @throws {PaymentError} `PAYMENT_NOT_FOUND`, `PAYMENT_INVALID_STATE` for a payment that is not paid,
   * `PAYMENT_REFUND_EXCEEDED` for an amount above what is left of it.
   */
  public async refundPayment(
    id: string,
    input: RefundInput = {}
  ): Promise<PaymentTransactionRecord> {
    const record = await this.getPayment(id);
    const held = isHeld(record);
    if ((record.status !== 'succeeded' && !held) || !record.providerPaymentId) {
      throw invalidState(record, 'refund');
    }
    return this.refund(
      record,
      input,
      await this.refundable(
        record,
        held ? await this.gatewayPayment(record) : undefined
      )
    );
  }

  /**
   * Accepts a payment held for an amount mismatch at what its gateway took: the payment takes the amount and the
   * currency of the gateway and moves on to its state, announced as usual, i.e. `payment.succeeded`. Refunds made
   * while it was held stay in its ledger.
   *
   * @param {string} id - The ID of the payment.
   * @return {Promise<PaymentRecord>} The payment.
   * @throws {PaymentError} `PAYMENT_NOT_FOUND`, `PAYMENT_INVALID_STATE` for a payment that is not held.
   */
  public async acceptPayment(id: string): Promise<PaymentRecord> {
    const record = await this.getPayment(id);
    if (!isHeld(record)) {
      throw invalidState(record, 'accept');
    }
    const applied = await this._sync.acceptPayment(
      record,
      await this.gatewayPayment(record)
    );
    await this._events.dispatch(applied.events);
    return applied.record!;
  }

  /**
   * Starts saving a payment method of a user without a payment: the client confirms the `clientSecret` of the next
   * action with the library of the gateway, and the method arrives in a webhook, announced as
   * `paymentMethod.attached`.
   *
   * @param {PaymentCustomerInput} input - The user, and the gateway or the country and currency selecting it.
   * @return {Promise<PaymentNextAction>} What the client does next.
   * @throws {PaymentError} `PAYMENT_CAPABILITY_UNSUPPORTED` for a gateway saving no payment methods.
   */
  public async createSetup(
    input: PaymentCustomerInput
  ): Promise<PaymentNextAction> {
    const customer = await this.ensureCustomer(input);
    await this.require(customer.provider, 'savedMethods');
    const setup = await this.call(customer.provider, 'createSetup', (gateway) =>
      gateway.createSetup(customer.providerCustomerId)
    );
    return this.withPublicKey(customer.provider, setup.nextAction);
  }

  /**
   * Lists the saved payment methods of a user, the default one first.
   *
   * @param {string | number} userId - The ID of the user.
   * @param {string} [gateway] - The name of a gateway. Default: the methods of every gateway.
   * @return {Promise<PaymentMethodRecord[]>} The payment methods.
   */
  public listPaymentMethods(
    userId: string | number,
    gateway?: string
  ): Promise<PaymentMethodRecord[]> {
    return this._store.methods.list(
      { userId: String(userId), ...(gateway ? { provider: gateway } : {}) },
      { orderBy: { isDefault: 'desc' } }
    );
  }

  /**
   * Reads the payment methods of a customer from the gateway: the new ones are saved, the removed ones deleted.
   *
   * @param {PaymentCustomerRecord} customer - The customer.
   * @return {Promise<PaymentMethodRecord[]>} The payment methods of the customer.
   */
  public async syncPaymentMethods(
    customer: PaymentCustomerRecord
  ): Promise<PaymentMethodRecord[]> {
    const { provider } = customer;
    const methods = await this.call(provider, 'listPaymentMethods', (gateway) =>
      gateway.listPaymentMethods(customer.providerCustomerId)
    );
    for (const method of methods) {
      const applied = await this._sync.applyPaymentMethod(provider, {
        ...method,
        customerId: customer.providerCustomerId
      });
      await this._events.dispatch(applied.events);
    }
    const known = new Set(methods.map((method) => method.id));
    for (const local of await this._store.methods.list({
      customerId: customer.id
    })) {
      if (!known.has(local.providerPaymentMethodId)) {
        const applied = await this._sync.applyPaymentMethod(
          provider,
          { id: local.providerPaymentMethodId, type: local.type },
          true
        );
        await this._events.dispatch(applied.events);
      }
    }
    return this._store.methods.list(
      { customerId: customer.id },
      { orderBy: { isDefault: 'desc' } }
    );
  }

  /**
   * Makes a saved payment method the one the subscriptions of its customer are charged to.
   *
   * @param {string} id - The ID of the payment method.
   * @return {Promise<PaymentMethodRecord>} The payment method.
   * @throws {PaymentError} `PAYMENT_METHOD_NOT_FOUND` for an unknown payment method.
   */
  public async setDefaultPaymentMethod(
    id: string
  ): Promise<PaymentMethodRecord> {
    const method = await this.getPaymentMethod(id);
    const customer = (await this._store.customers.findById(method.customerId))!;
    await this.call(method.provider, 'setDefaultPaymentMethod', (gateway) =>
      gateway.setDefaultPaymentMethod(
        customer.providerCustomerId,
        method.providerPaymentMethodId
      )
    );
    await this._store.methods.updateWhere(
      { customerId: customer.id, isDefault: true },
      { isDefault: false }
    );
    await this._store.customers.update(customer.id, {
      defaultPaymentMethodId: id
    });
    return this._store.methods.update(id, { isDefault: true });
  }

  /**
   * Removes a saved payment method, at the gateway too.
   *
   * @param {string} id - The ID of the payment method.
   * @throws {PaymentError} `PAYMENT_METHOD_NOT_FOUND` for an unknown payment method.
   */
  public async detachPaymentMethod(id: string): Promise<void> {
    const method = await this.getPaymentMethod(id);
    await this.call(method.provider, 'detachPaymentMethod', (gateway) =>
      gateway.detachPaymentMethod(method.providerPaymentMethodId)
    );
    const applied = await this._sync.applyPaymentMethod(
      method.provider,
      { id: method.providerPaymentMethodId, type: method.type },
      true
    );
    await this._events.dispatch(applied.events);
  }

  /**
   * Returns a saved payment method.
   *
   * @param {string} id - The ID of the payment method.
   * @return {Promise<PaymentMethodRecord>} The payment method.
   * @throws {PaymentError} `PAYMENT_METHOD_NOT_FOUND` for an unknown payment method.
   */
  public async getPaymentMethod(id: string): Promise<PaymentMethodRecord> {
    const method = await this._store.methods.findById(id);
    if (!method) {
      throw new PaymentError(
        ErrorCode.PaymentMethodNotFound,
        `No payment method '${id}' found`,
        { id }
      );
    }
    return method;
  }

  /**
   * Reads the payments in a state that is not final from their gateways again, catching the webhooks never
   * received, and cancels the ones left unpaid longer than `payments.pendingTtl`.
   *
   * @param {Date} now - The current time.
   * @param {number} limit - The most payments to read.
   * @return {Promise<number>} The number of payments read or canceled.
   */
  public async reconcile(now: Date, limit: number): Promise<number> {
    const stale = await this._store.payments.list(
      {
        status: { in: OPEN_STATUSES.filter((status) => status !== 'failed') },
        updatedAt: {
          lt: new Date(now.valueOf() - paymentsConfig.RECONCILE_AFTER)
        }
      },
      { orderBy: { updatedAt: 'asc' }, take: limit }
    );
    let handled = 0;
    for (const record of stale) {
      try {
        const { payment } = await this.resume(record);
        const expired =
          paymentsConfig.PENDING_TTL > 0 &&
          ['pending', 'requiresAction'].includes(payment.status) &&
          payment.createdAt.valueOf() <
            now.valueOf() - paymentsConfig.PENDING_TTL;
        if (expired) {
          await this.cancelPayment(payment.id);
        } else if (payment.status === record.status) {
          // Read again only after another `payments.reconcileAfter`
          await this._store.payments.update(record.id, { updatedAt: now });
        }
        handled++;
      } catch (e) {
        logger.warn(
          { err: e, payment: record.id, gateway: record.provider },
          'Payment not reconciled'
        );
      }
    }
    return handled;
  }

  /**
   * Returns a next action with the public key of its gateway, which the client confirms it with.
   *
   * @param {string} provider - The name of the gateway.
   * @param {PaymentNextAction} action - The next action.
   * @return {PaymentNextAction} The action, a `confirm` one with the public key.
   */
  public withPublicKey(
    provider: string,
    action: PaymentNextAction
  ): PaymentNextAction {
    return action.type === 'confirm'
      ? {
          ...action,
          publicKey:
            action.publicKey ?? this._registry.config(provider).publicKey
        }
      : action;
  }

  /**
   * Returns the URL of the return route of a payment, where the gateway sends the customer back.
   *
   * @param {string} id - The ID of the payment.
   * @return {string} The URL.
   */
  public returnUrl(id: string): string {
    return `${appConfig.HOSTNAME.replace(/\/+$/, '')}/payments/return/${id}`;
  }

  /**
   * Runs a call of a gateway in its span.
   *
   * @param {string} provider - The name of the gateway.
   * @param {string} operation - The method of the gateway, the name of the span.
   * @param {Function} fn - The call.
   * @return {Promise<Object>} The result of the call.
   */
  public async call<T>(
    provider: string,
    operation: string,
    fn: (gateway: PaymentGateway) => Promise<T>
  ): Promise<T> {
    const gateway = await this._registry.gateway(provider);
    return traceGatewayCall(provider, gateway.config.driver, operation, () =>
      fn(gateway)
    );
  }

  /**
   * Checks that a gateway has a capability.
   *
   * @param {string} provider - The name of the gateway.
   * @param {PaymentCapability} capability - The capability.
   * @throws {PaymentError} `PAYMENT_CAPABILITY_UNSUPPORTED` when the gateway has not.
   */
  public async require(
    provider: string,
    capability: PaymentCapability
  ): Promise<void> {
    const gateway = await this._registry.gateway(provider);
    if (!gateway.supports(capability)) {
      throw new PaymentError(
        ErrorCode.PaymentCapabilityUnsupported,
        `The '${provider}' gateway has no ${capability}`,
        { gateway: provider, capability }
      );
    }
  }

  /** @internal */
  private currency(input: { currency?: string }): string {
    return normalizeCurrency(input.currency);
  }

  /**
   * Finds the payment of the idempotency key of a call, which must be the one of the same amount, currency and user:
   * a key of a client never returns the payment of another one.
   *
   * @internal
   */
  private async findByKey(
    input: CreatePaymentInput | CreateCheckoutInput,
    currency: string,
    operation: string
  ): Promise<PaymentRecord | null> {
    const key = input.idempotencyKey;
    const existing = key
      ? await this._store.payments.find({ idempotencyKey: key })
      : null;
    if (
      existing &&
      (existing.amount !== input.amount ||
        existing.currency !== currency ||
        existing.userId !== (toId(input.userId) ?? null))
    ) {
      throw new PaymentError(
        ErrorCode.PaymentRequestInvalid,
        'The idempotency key was used for a payment of another amount, currency or user',
        { gateway: existing.provider, operation, param: 'idempotencyKey' }
      );
    }
    return existing;
  }

  /** @internal */
  private async customerOf(
    input: CreatePaymentInput | CreateCheckoutInput,
    provider: string
  ): Promise<PaymentCustomerRecord | null> {
    return input.userId === undefined
      ? null
      : this.ensureCustomer({
          userId: input.userId,
          email: input.email,
          name: input.name,
          locale: input.locale,
          gateway: provider
        });
  }

  /** @internal */
  private async methodOf(
    id: string,
    customer: PaymentCustomerRecord | null
  ): Promise<PaymentMethodRecord> {
    const method = await this._store.methods.findById(id);
    if (!method || method.customerId !== customer?.id) {
      throw new PaymentError(
        ErrorCode.PaymentMethodNotFound,
        `No payment method '${id}' of the customer found`,
        { id }
      );
    }
    return method;
  }

  /**
   * Stores the payment before the gateway is called, so its webhooks always find it, or returns the one another call
   * stored with the idempotency key first.
   *
   * @internal
   */
  private async createRecord(
    input: CreatePaymentInput | CreateCheckoutInput,
    data: Partial<PaymentRecord>
  ): Promise<PaymentRecord> {
    try {
      return await this._store.payments.create({
        ...data,
        status: 'pending',
        amount: input.amount,
        userId: toId(input.userId) ?? null,
        email: input.email ?? null,
        description: input.description ?? null,
        reference: input.reference ?? null,
        referenceType: input.referenceType ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        metadata: input.metadata ?? null
      });
    } catch (e) {
      const existing = isUniqueViolation(e)
        ? await this.findByKey(input, data.currency!, 'createPayment')
        : null;
      if (!existing) {
        throw e;
      }
      return existing;
    }
  }

  /** @internal */
  private metadata(
    input: CreatePaymentInput | CreateCheckoutInput,
    record: PaymentRecord
  ): PaymentMetadata {
    return {
      ...input.metadata,
      ...(input.reference ? { reference: input.reference } : {}),
      [PAYMENT_METADATA_KEY]: record.id
    };
  }

  /** Applies a payment of a gateway to its record, and announces what changed. @internal */
  private async applied(
    provider: string,
    payment: GatewayPayment,
    recordId: string
  ): Promise<PaymentResult> {
    const applied = await this._sync.applyPayment(provider, payment, recordId);
    await this._events.dispatch(applied.events);
    return {
      payment: applied.record ?? (await this.getPayment(recordId)),
      nextAction: this.withPublicKey(provider, payment.nextAction)
    };
  }

  /** Reads the payment of a record from its gateway. @internal */
  private gatewayPayment(record: PaymentRecord): Promise<GatewayPayment> {
    return this.call(record.provider, 'getPayment', (gateway) =>
      gateway.getPayment(record.providerPaymentId!)
    );
  }

  /**
   * Tells what is left to refund of a payment, a pending refund counted as made: of a held one, what its gateway
   * took, in the currency it took it in.
   *
   * @internal
   */
  private async refundable(
    record: PaymentRecord,
    taken?: GatewayPayment
  ): Promise<Refundable> {
    // A pending refund is money on its way back: never refunded again, nor a reason to reuse the key of its call
    const refunds = await this._store.transactions.list({
      paymentId: record.id,
      type: 'refund',
      status: { in: ['pending', 'succeeded'] }
    });
    const refunded = Math.max(
      taken?.amountRefunded ?? record.amountRefunded,
      refunds.reduce((sum, entry) => sum + entry.amount, 0)
    );
    return {
      currency: taken?.currency.toUpperCase() ?? record.currency,
      refunded,
      refundable: (taken?.amountCaptured ?? record.amountCaptured) - refunded
    };
  }

  /** Refunds a payment at its gateway and records the refund. @internal */
  private async refund(
    record: PaymentRecord,
    input: RefundInput,
    { currency, refunded, refundable }: Refundable
  ): Promise<PaymentTransactionRecord> {
    const amount = input.amount ?? refundable;
    if (input.amount !== undefined) {
      validateAmount(input.amount, currency);
    }
    if (amount <= 0 || amount > refundable) {
      throw new PaymentError(
        ErrorCode.PaymentRefundExceeded,
        `The refund of ${amount} is above the ${refundable} left of the payment '${record.id}'`,
        { id: record.id, amount, refundable }
      );
    }
    const refund = await this.call(
      record.provider,
      'refundPayment',
      (gateway) =>
        gateway.refundPayment({
          paymentId: record.providerPaymentId!,
          amount,
          currency,
          reason: input.reason,
          // Without a key of the caller, the same refund asked twice is made once
          idempotencyKey: `refund-${record.id}-${input.idempotencyKey ?? `${refunded}-${amount}`}`,
          metadata: { [PAYMENT_METADATA_KEY]: record.id }
        })
    );
    const applied = await this._sync.applyRefund(record.provider, refund);
    await this._events.dispatch(applied.events);
    return applied.record!;
  }

  /** Cancels a payment without calling its gateway, announced as `payment.canceled`. @internal */
  private async markCanceled(record: PaymentRecord): Promise<PaymentRecord> {
    const moved = await this._store.payments.updateWhere(
      { id: record.id, status: record.status },
      { status: 'canceled', canceledAt: new Date() }
    );
    if (moved) {
      await this._events.dispatch([
        await this._sync.event('payment.canceled', record.provider, {
          userId: record.userId,
          paymentId: record.id
        })
      ]);
    }
    return this.getPayment(record.id);
  }

  /**
   * Closes the hosted page of a payment at its gateway, and applies a payment made on the page in the meantime.
   *
   * @internal
   */
  private async closeCheckout(record: PaymentRecord): Promise<PaymentRecord> {
    const checkout = await this.call(
      record.provider,
      'expireCheckout',
      (gateway) => gateway.expireCheckout(record.providerCheckoutId!)
    );
    return checkout.paymentId ? (await this.resume(record)).payment : record;
  }

  /** Reads a payment from its gateway, the state and the next action it has now. @internal */
  private async resume(record: PaymentRecord): Promise<PaymentResult> {
    const { provider } = record;
    let providerPaymentId = record.providerPaymentId;
    if (!providerPaymentId && record.providerCheckoutId) {
      const checkout = await this.call(provider, 'getCheckout', (gateway) =>
        gateway.getCheckout(record.providerCheckoutId!)
      );
      providerPaymentId = checkout.paymentId ?? null;
      if (!providerPaymentId) {
        if (checkout.status === 'expired') {
          await this._events.dispatch(
            await this._sync.expireCheckout(provider, checkout)
          );
        }
        return {
          payment: await this.getPayment(record.id),
          nextAction:
            checkout.status === 'open' && checkout.url
              ? { type: 'redirect', url: checkout.url }
              : { type: 'none' }
        };
      }
    }
    if (!providerPaymentId || isFinalStatus(record.status)) {
      return { payment: record, nextAction: { type: 'none' } };
    }
    const payment = await this.call(provider, 'getPayment', (gateway) =>
      gateway.getPayment(providerPaymentId)
    );
    return this.applied(provider, payment, record.id);
  }

  /** Records a payment the gateway refused before creating it. @internal */
  private async decline(
    record: PaymentRecord,
    error: PaymentError<ErrorCode.PaymentDeclined>
  ): Promise<void> {
    const moved = await this._store.payments.updateWhere(
      { id: record.id, status: 'pending' },
      {
        status: 'failed',
        failureCode:
          error.details?.declineCode ?? error.details?.providerCode ?? null,
        failureMessage: error.message
      }
    );
    if (moved) {
      await this._events.dispatch([
        await this._sync.event('payment.failed', record.provider, {
          userId: record.userId,
          paymentId: record.id
        })
      ]);
    }
  }
}

function toId(id: string | number | undefined): string | undefined {
  return id === undefined ? undefined : String(id);
}

/** What is left to refund of a payment, and the currency of its refunds. */
type Refundable = { currency: string; refunded: number; refundable: number };

/** Tells whether a payment is held for an amount mismatch, its money neither kept nor given back yet. */
function isHeld(record: PaymentRecord): boolean {
  return (
    record.failureCode === AMOUNT_MISMATCH && !isFinalStatus(record.status)
  );
}

/**
 * Tells whether the gateway never answered the call creating a payment, i.e. an unreachable one: a retry with the
 * idempotency key of the payment sends it again, with the key of its first call, so the gateway creates it once.
 */
function isUnsent(record: PaymentRecord): boolean {
  return (
    record.status === 'pending' &&
    !record.providerPaymentId &&
    !record.providerCheckoutId
  );
}

/** The time a payment may be sent again in, below the day the gateways remember an idempotency key for. */
const RESEND_WINDOW = 23 * 3_600_000;

/** Refuses to send a payment again whose first call the gateway may have forgotten, which would charge it twice. */
function resendable(record: PaymentRecord): PaymentRecord {
  if (new Date(record.createdAt).valueOf() < Date.now() - RESEND_WINDOW) {
    throw invalidState(record, 'retry');
  }
  return record;
}

function invalidState(record: PaymentRecord, action: string): PaymentError {
  return new PaymentError(
    ErrorCode.PaymentInvalidState,
    `Cannot ${action} the payment '${record.id}', it is ${record.status}`,
    { id: record.id, status: record.status, action }
  );
}
