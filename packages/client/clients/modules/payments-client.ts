import { BaseModule, RawModuleClient } from './base-module';
import { BaseClientInterface } from '../base-client-interface';
import {
  PAYMENTS_OPERATIONS,
  PAYMENTS_RECORD_TYPES,
  PAYMENTS_TYPES
} from '../../constants';
import { RequestOptions } from '../../types/http';

export type PaymentsType = Record<
  (typeof PAYMENTS_TYPES)[number] | keyof typeof PAYMENTS_RECORD_TYPES,
  unknown
>;

export type PaymentsInterface = {
  [K in keyof typeof PAYMENTS_OPERATIONS]: (...args: any[]) => Promise<any>;
};

/** A subscription with what the client does next to complete its first payment. */
export type PaymentsSubscriptionResult<Payments extends PaymentsType> = Omit<
  Payments['subscriptionResponse'],
  'subscription'
> & { subscription: Payments['subscription'] };

/**
 * The payments of the signed-in user with `@appweaver/payments` and its `payments.routes.enabled`: saving a payment
 * method, subscribing to a plan, the billing page of the gateway, and the refunds and captures of the admin roles.
 * The records (payments, payment methods, subscriptions, invoices, plans) are read with their resource clients. A
 * one-time payment is created by a route of the application, which sets its amount.
 */
export class PaymentsClient<Payments extends PaymentsType>
  extends BaseModule
  implements PaymentsInterface
{
  constructor(
    client: BaseClientInterface,
    public readonly basePath: string
  ) {
    super(client);
  }

  /**
   * The same operations, each resolving to `{ data, error, response }` instead of its data, and not throwing for an
   * error response. Use it to read the status or the headers of a response, or to handle an error inline.
   *
   * @example
   * const { data, error, response } = await client.payments.raw.subscribe(request);
   */
  public get raw(): RawModuleClient<
    PaymentsClient<Payments>,
    PaymentsInterface
  > {
    return this.rawClient();
  }

  /**
   * Starts saving a payment method of the signed-in user without a payment. The `clientSecret` of the next action
   * is confirmed with the library of the gateway, and the saved method arrives with a webhook of the gateway.
   *
   * @param {Object} request - The gateway, or the country selecting it.
   * @param {RequestOptions} options - Additional request options.
   * @return What the client does next: `confirm` with the `clientSecret` and the `publicKey`, or `redirect`.
   */
  public async setupPaymentMethod(
    request: Payments['setupRequest'] = {},
    options: RequestOptions = {}
  ): Promise<Payments['setupResponse']> {
    return this.sendRequest('post', `${this.basePath}/payment-methods/setup`, {
      ...options,
      body: request
    });
  }

  /**
   * Makes a saved payment method the one the subscriptions of the signed-in user are charged to.
   *
   * @param {string} id - The id of the payment method.
   * @param {RequestOptions} options - Additional request options.
   * @return The payment method.
   */
  public async setDefaultPaymentMethod(
    id: string,
    options: RequestOptions = {}
  ): Promise<Payments['paymentMethod']> {
    return this.sendRequest(
      'post',
      `${this.basePath}/payment-methods/{id}/default`,
      this.withId(id, options)
    );
  }

  /**
   * Removes a saved payment method of the signed-in user, at the gateway too.
   *
   * @param {string} id - The id of the payment method.
   * @param {RequestOptions} options - Additional request options.
   */
  public async removePaymentMethod(
    id: string,
    options: RequestOptions = {}
  ): Promise<void> {
    return this.sendRequest(
      'delete',
      `${this.basePath}/payment-methods/{id}`,
      this.withId(id, options)
    );
  }

  /**
   * Subscribes the signed-in user to a plan, charged to a saved payment method. A subscription whose first payment
   * the bank wants confirmed stays `incomplete` until the client confirms the next action.
   *
   * @param {Object} request - The key of the plan, its quantity, the payment method, and the gateway or the country.
   * @param {RequestOptions} options - Additional request options.
   * @return The subscription and what the client does next.
   */
  public async subscribe(
    request: Payments['subscribeRequest'],
    options: RequestOptions = {}
  ): Promise<PaymentsSubscriptionResult<Payments>> {
    return this.sendRequest(
      'post',
      `${this.basePath}/payment-subscriptions/subscribe`,
      { ...options, body: request }
    );
  }

  /**
   * Starts a subscription of the signed-in user on a hosted page of the gateway, where they enter their payment
   * method: open the `url` of the `redirect` next action. The subscription starts once the page is completed.
   *
   * @param {Object} request - The key of the plan, its quantity, and the gateway or the country.
   * @param {RequestOptions} options - Additional request options.
   * @return The subscription and the `redirect` next action.
   */
  public async subscribeCheckout(
    request: Payments['checkoutRequest'],
    options: RequestOptions = {}
  ): Promise<PaymentsSubscriptionResult<Payments>> {
    return this.sendRequest(
      'post',
      `${this.basePath}/payment-subscriptions/checkout`,
      { ...options, body: request }
    );
  }

  /**
   * Cancels a subscription of the signed-in user: with the period they paid for, or at once with
   * `atPeriodEnd: false`.
   *
   * @param {string} id - The id of the subscription.
   * @param {Object} request - Whether the subscription is kept until the end of its period.
   * @param {RequestOptions} options - Additional request options.
   * @return The subscription.
   */
  public async cancelSubscription(
    id: string,
    request: Payments['cancelSubscriptionRequest'] = {},
    options: RequestOptions = {}
  ): Promise<Payments['subscription']> {
    return this.sendRequest(
      'post',
      `${this.basePath}/payment-subscriptions/{id}/cancel`,
      this.withId(id, { ...options, body: request })
    );
  }

  /**
   * Keeps a subscription of the signed-in user that was canceled with the end of its period.
   *
   * @param {string} id - The id of the subscription.
   * @param {RequestOptions} options - Additional request options.
   * @return The subscription.
   */
  public async resumeSubscription(
    id: string,
    options: RequestOptions = {}
  ): Promise<Payments['subscription']> {
    return this.sendRequest(
      'post',
      `${this.basePath}/payment-subscriptions/{id}/resume`,
      this.withId(id, options)
    );
  }

  /**
   * Moves a subscription of the signed-in user to another plan of its gateway.
   *
   * @param {string} id - The id of the subscription.
   * @param {Object} request - The key of the new plan and its quantity.
   * @param {RequestOptions} options - Additional request options.
   * @return The subscription.
   */
  public async changePlan(
    id: string,
    request: Payments['changePlanRequest'],
    options: RequestOptions = {}
  ): Promise<Payments['subscription']> {
    return this.sendRequest(
      'post',
      `${this.basePath}/payment-subscriptions/{id}/plan`,
      this.withId(id, { ...options, body: request })
    );
  }

  /**
   * Creates a session of the page of the gateway where the signed-in user manages their payment methods,
   * subscriptions and invoices.
   *
   * @param {Object} request - Where the page sends the user back, and the gateway or the country.
   * @param {RequestOptions} options - Additional request options.
   * @return The `url` of the page.
   */
  public async portal(
    request: Payments['portalRequest'] = {},
    options: RequestOptions = {}
  ): Promise<Payments['portalResponse']> {
    return this.sendRequest('post', `${this.basePath}/payments/portal`, {
      ...options,
      body: request
    });
  }

  /**
   * Refunds a paid payment, all of it or an amount in minor units. For the admin roles only.
   *
   * @param {string} id - The id of the payment.
   * @param {Object} request - The amount, what is left of the payment by default, and the reason.
   * @param {RequestOptions} options - Additional request options.
   * @return The ledger entry of the refund.
   */
  public async refund(
    id: string,
    request: Payments['refundRequest'] = {},
    options: RequestOptions = {}
  ): Promise<Payments['transaction']> {
    return this.sendRequest(
      'post',
      `${this.basePath}/payments/{id}/refund`,
      this.withId(id, { ...options, body: request })
    );
  }

  /**
   * Captures an authorized payment, all of it or an amount in minor units. For the admin roles only.
   *
   * @param {string} id - The id of the payment.
   * @param {Object} request - The amount, the authorized one by default.
   * @param {RequestOptions} options - Additional request options.
   * @return The payment.
   */
  public async capture(
    id: string,
    request: Payments['captureRequest'] = {},
    options: RequestOptions = {}
  ): Promise<Payments['payment']> {
    return this.sendRequest(
      'post',
      `${this.basePath}/payments/{id}/capture`,
      this.withId(id, { ...options, body: request })
    );
  }

  /**
   * Cancels a payment that is not paid yet, releasing its authorization. For the admin roles only.
   *
   * @param {string} id - The id of the payment.
   * @param {RequestOptions} options - Additional request options.
   * @return The payment.
   */
  public async cancel(
    id: string,
    options: RequestOptions = {}
  ): Promise<Payments['payment']> {
    return this.sendRequest(
      'post',
      `${this.basePath}/payments/{id}/cancel`,
      this.withId(id, options)
    );
  }

  /**
   * Accepts a payment held for an amount mismatch at the amount and the currency its gateway took. For the admin
   * roles only.
   *
   * @param {string} id - The id of the payment.
   * @param {RequestOptions} options - Additional request options.
   * @return The payment.
   */
  public async accept(
    id: string,
    options: RequestOptions = {}
  ): Promise<Payments['payment']> {
    return this.sendRequest(
      'post',
      `${this.basePath}/payments/{id}/accept`,
      this.withId(id, options)
    );
  }

  /**
   * Reads a payment from its gateway again, applying a change no webhook told of. For the admin roles only.
   *
   * @param {string} id - The id of the payment.
   * @param {RequestOptions} options - Additional request options.
   * @return The payment.
   */
  public async sync(
    id: string,
    options: RequestOptions = {}
  ): Promise<Payments['payment']> {
    return this.sendRequest(
      'post',
      `${this.basePath}/payments/{id}/sync`,
      this.withId(id, options)
    );
  }

  /** @internal */
  private withId(id: string, options: RequestOptions): RequestOptions {
    return {
      ...options,
      params: { ...(options.params ?? {}), path: { id } }
    };
  }
}
