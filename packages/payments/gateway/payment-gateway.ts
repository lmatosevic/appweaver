import { ErrorCode, HealthCheckResult, PaymentError } from '@appweaver/common';
import {
  GatewayCheckout,
  GatewayCheckoutInput,
  GatewayConfig,
  GatewayCustomer,
  GatewayCustomerInput,
  GatewayEvent,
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
  WebhookHeaders
} from '../types';

/** The class of a driver, created once per gateway using it. */
export type PaymentGatewayClass = new (config: GatewayConfig) => PaymentGateway;

/**
 * The driver of the gateways of one payment provider, provided by a module as a `PaymentGateway` provider named by
 * the driver name, i.e. `stripe` of `@appweaver/stripe`. It speaks the amounts in the minor units of their currency
 * and the statuses of the module, sends the idempotency key of every write, and throws a `PaymentError`:
 * `PAYMENT_DECLINED` for a refused payment, `PAYMENT_REQUEST_INVALID` for a request the provider rejects,
 * `PAYMENT_GATEWAY_UNAVAILABLE` for the errors a retry may not have, `PAYMENT_GATEWAY_FAILED` otherwise.
 */
export abstract class PaymentGateway {
  /** What the gateway can do, a method of a missing capability throwing `PAYMENT_CAPABILITY_UNSUPPORTED`. */
  abstract readonly capabilities: readonly PaymentCapability[];

  constructor(public readonly config: GatewayConfig) {}

  abstract createCustomer(
    input: GatewayCustomerInput
  ): Promise<GatewayCustomer>;

  abstract updateCustomer(
    customerId: string,
    input: GatewayCustomerInput
  ): Promise<GatewayCustomer>;

  abstract deleteCustomer(customerId: string): Promise<void>;

  /** Creates a payment, confirmed at once with a saved payment method, otherwise by the client. */
  abstract createPayment(input: GatewayPaymentInput): Promise<GatewayPayment>;

  abstract getPayment(paymentId: string): Promise<GatewayPayment>;

  /** Cancels a payment that is not paid, releasing an authorization. */
  abstract cancelPayment(paymentId: string): Promise<GatewayPayment>;

  abstract refundPayment(input: GatewayRefundInput): Promise<GatewayRefund>;

  /**
   * Verifies the signature of a webhook request against the secret of the gateway, and its age against the
   * tolerance, then normalizes its event.
   *
   * @param {Buffer} body - The body of the request as it was received.
   * @param {WebhookHeaders} headers - The headers of the request.
   * @param {number} tolerance - How old the signature may be, in milliseconds.
   * @throws {PaymentError} `PAYMENT_WEBHOOK_INVALID` for a missing or wrong signature, or one too old.
   */
  abstract verifyWebhook(
    body: Buffer,
    headers: WebhookHeaders,
    tolerance: number
  ): Promise<GatewayEvent>;

  /** Checks that the provider answers the credentials of the gateway. */
  abstract checkHealth(): Promise<HealthCheckResult>;

  /** Takes the money of an authorized payment, a part of it when an amount is given. */
  public async capturePayment(
    paymentId: string,
    amount?: number,
    idempotencyKey?: string
  ): Promise<GatewayPayment> {
    return this.unsupported('manualCapture');
  }

  /** Creates a hosted page the customer pays or subscribes on. */
  public async createCheckout(
    input: GatewayCheckoutInput
  ): Promise<GatewayCheckout> {
    return this.unsupported('checkout');
  }

  public async getCheckout(checkoutId: string): Promise<GatewayCheckout> {
    return this.unsupported('checkout');
  }

  /**
   * Closes a hosted page that is still open, so it cannot be paid anymore, and returns the page as it is then: a
   * page that was paid or expired before is returned unchanged.
   */
  public async expireCheckout(checkoutId: string): Promise<GatewayCheckout> {
    return this.unsupported('checkout');
  }

  /** Starts saving a payment method of a customer, confirmed by the client. */
  public async createSetup(
    customerId: string,
    idempotencyKey?: string
  ): Promise<GatewaySetup> {
    return this.unsupported('savedMethods');
  }

  public async listPaymentMethods(
    customerId: string
  ): Promise<GatewayPaymentMethod[]> {
    return this.unsupported('savedMethods');
  }

  public async detachPaymentMethod(paymentMethodId: string): Promise<void> {
    return this.unsupported('savedMethods');
  }

  /** Sets the payment method the subscriptions and the invoices of a customer are charged to. */
  public async setDefaultPaymentMethod(
    customerId: string,
    paymentMethodId: string
  ): Promise<void> {
    return this.unsupported('savedMethods');
  }

  public async createSubscription(
    input: GatewaySubscriptionInput
  ): Promise<GatewaySubscription> {
    return this.unsupported('subscriptions');
  }

  public async getSubscription(
    subscriptionId: string
  ): Promise<GatewaySubscription> {
    return this.unsupported('subscriptions');
  }

  public async updateSubscription(
    subscriptionId: string,
    update: GatewaySubscriptionUpdate
  ): Promise<GatewaySubscription> {
    return this.unsupported('subscriptions');
  }

  /** Ends a subscription at once. Ending it with its period is an update setting `cancelAtPeriodEnd`. */
  public async cancelSubscription(
    subscriptionId: string
  ): Promise<GatewaySubscription> {
    return this.unsupported('subscriptions');
  }

  public async getInvoice(invoiceId: string): Promise<GatewayInvoice> {
    return this.unsupported('subscriptions');
  }

  /** Lists the recurring prices of the account, synchronized into the plans. */
  public async listPrices(): Promise<GatewayPrice[]> {
    return this.unsupported('prices');
  }

  /** Creates a session of the page of the gateway where a customer manages their payment methods and subscriptions. */
  public async createPortalSession(
    customerId: string,
    returnUrl: string
  ): Promise<{ url: string }> {
    return this.unsupported('portal');
  }

  /** Tells whether the gateway has a capability. */
  public supports(capability: PaymentCapability): boolean {
    return this.capabilities.includes(capability);
  }

  /** @internal */
  private unsupported(capability: PaymentCapability): never {
    throw new PaymentError(
      ErrorCode.PaymentCapabilityUnsupported,
      `The '${this.config.driver}' driver of the '${this.config.name}' gateway has no ${capability}`,
      { gateway: this.config.name, capability }
    );
  }
}
