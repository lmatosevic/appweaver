import { Type } from 'typebox';
import { defineConfig, Duration, Size } from '@appweaver/common';

/** A gateway of the `payments.gateways` config: an account at a payment provider, reached by a driver. */
export const paymentGatewaySchema = Type.Object({
  /** The driver talking to the provider, i.e. `stripe`. Default: the name of the gateway. */
  driver: Type.Optional(Type.String()),
  /** The secret API key of the account, i.e. `sk_live_...`. */
  secretKey: Type.Optional(Type.String({ secret: true })),
  /** The public key the clients confirm the payments with, i.e. `pk_live_...`. */
  publicKey: Type.Optional(Type.String()),
  /** The signing secret of the webhook endpoint, i.e. `whsec_...`. */
  webhookSecret: Type.Optional(Type.String({ secret: true })),
  /** The version of the provider API, i.e. `2026-11-18.endive`. Default: the one the driver is built for. */
  apiVersion: Type.Optional(Type.String()),
  /** The base URL of the provider API, i.e. of a mock server. Default: the one of the driver. */
  apiUrl: Type.Optional(Type.String()),
  /** The countries the gateway takes the payments of, ISO 3166-1 alpha-2 codes, i.e. `['US', 'CA']`. Default: none,
   * so only the default gateway or a call naming it uses it. */
  countries: Type.Optional(Type.Array(Type.String())),
  /** The currencies the gateway takes the payments of when no country selects one, ISO 4217 codes. Default: none. */
  currencies: Type.Optional(Type.Array(Type.String())),
  /** The timeout of a request, milliseconds or a duration string. Default: `payments.timeout`. */
  timeout: Type.Optional(Duration()),
  /** The retries of a failed request. Default: `payments.maxRetries`. */
  maxRetries: Type.Optional(Type.Integer())
});

export const paymentsConfig = defineConfig('payments', {
  /** The gateways by name, i.e. `{ "stripe": { "secretKey": "sk_..." } }`, each property also a variable
   * (`PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY`). The name is stored with every record and ends the URL of the webhooks
   * of the gateway. The `fake` gateway is built in, outside of production. Default: `{}`. */
  GATEWAYS: Type.Record(Type.String(), paymentGatewaySchema, { default: {} }),
  /** The gateway of a call naming none whose country and currency select none. Default: the only configured gateway,
   * otherwise `fake`. */
  DEFAULT_GATEWAY: Type.Optional(Type.String()),
  /** The currency of a payment setting none, an ISO 4217 code. Default: `'USD'`. */
  CURRENCY: Type.String({ default: 'USD' }),
  /** The currencies a payment may be created in, ISO 4217 codes, empty for any. Default: `[]`. */
  CURRENCIES: Type.Array(Type.String(), { default: [] }),
  /** The URL the user is sent to once a hosted checkout is paid, the ID and the status of the payment added to its
   * query. Default: the `app.hostname` config. */
  SUCCESS_URL: Type.Optional(Type.String()),
  /** The URL the user is sent to when leaving a hosted checkout unpaid. Default: `payments.successUrl`. */
  CANCEL_URL: Type.Optional(Type.String()),
  /** How long a payment may stay unpaid before it is canceled, milliseconds or a duration string, `0` to keep it.
   * Default: `'1d'`. */
  PENDING_TTL: Duration({ default: '1d' }),
  /** The age from which a payment or a subscription in a state that is not final is read from its gateway again,
   * catching the webhooks never received, milliseconds or a duration string. Default: `'15m'`. */
  RECONCILE_AFTER: Duration({ default: '15m' }),
  /** How long the delivered events of the payments are kept, milliseconds or a duration string, `0` to keep them.
   * Default: `'90d'`. */
  EVENT_RETENTION: Duration({ default: '90d' }),
  /** The attempts of delivering an event to its handlers, before it is marked as failed. Default: `5`. */
  EVENT_MAX_ATTEMPTS: Type.Integer({ default: 5, minimum: 1 }),
  /** The timeout of a request to a gateway, milliseconds or a duration string. Default: `30000`. */
  TIMEOUT: Duration({ default: 30000 }),
  /** The retries of a request failing on the network or with a server error. Default: `2`. */
  MAX_RETRIES: Type.Integer({ default: 2, minimum: 0 }),
  /** The jobs of the `payments` queue a worker runs at once. Default: `4`. */
  QUEUE_CONCURRENCY: Type.Integer({ default: 4, minimum: 1 }),
  /** The gateways the health check of the payment service checks. Default: `[]`. */
  HEALTH_CHECK_GATEWAYS: Type.Array(Type.String(), { default: [] })
});

export const paymentsWebhooksConfig = defineConfig('payments.webhooks', {
  /** How old the signature of a webhook may be, against the replay of a captured one, milliseconds or a duration
   * string. Default: `'5m'`. */
  TOLERANCE: Duration({ default: '5m' }),
  /** The maximum size of the body of a webhook, bytes or a size string. Default: `'1MB'`. */
  BODY_MAX_SIZE: Size({ default: '1MB', minimum: 1 }),
  /** Read the object of an event from its gateway before applying it, so the events delivered out of order cannot
   * move a record back. Default: `true`. */
  REFETCH: Type.Boolean({ default: true }),
  /** The attempts of processing a received event, before it is marked as failed. Default: `5`. */
  MAX_ATTEMPTS: Type.Integer({ default: 5, minimum: 1 }),
  /** How long the processed events are kept, milliseconds or a duration string, `0` to keep them. The failed ones
   * are kept. Default: `'30d'`. */
  RETENTION: Duration({ default: '30d' })
});

export const paymentsRoutesConfig = defineConfig('payments.routes', {
  /** Register the routes of the payments: the records of the user (payments, payment methods, subscriptions,
   * invoices, plans), saving a card, subscribing to a plan and the billing portal, and the refunds of the admin
   * roles. The webhook and return routes are registered without it. Default: `false`. */
  ENABLED: Type.Boolean({ default: false }),
  /** The roles reading the records of every user, and capturing, canceling and refunding the payments. Default:
   * `['Admin']`. */
  ADMIN_ROLES: Type.Array(Type.String(), { default: ['Admin'] })
});

export const paymentsSubscriptionsConfig = defineConfig(
  'payments.subscriptions',
  {
    /** Enable the recurring payments. Off, the `PaymentPlan`, `PaymentSubscription` and `PaymentInvoice` models get no
     * tables, the `SubscriptionsService` fails with `PAYMENT_SUBSCRIPTIONS_DISABLED`, the routes of the subscriptions
     * are not registered and the webhook events of the subscriptions and invoices are ignored. Default: `true`. */
    ENABLED: Type.Boolean({ default: true }),
    /** How long a subscription whose renewal failed still counts as active, while the gateway retries the payment,
     * milliseconds or a duration string. Default: `'3d'`. */
    GRACE_PERIOD: Duration({ default: '3d' }),
    /** Charge or credit the difference of a plan change for the rest of the period. Default: `true`. */
    PRORATE: Type.Boolean({ default: true })
  }
);

export const paymentsEmailsConfig = defineConfig('payments.emails', {
  /** Send the emails of the payments to the customers, with a mailer and a template engine. Default: `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** Send the receipt of a paid payment (`emails/payment-receipt`). Default: `true`. */
  RECEIPT: Type.Boolean({ default: true }),
  /** Tell the customer a payment failed (`emails/payment-failed`). Default: `true`. */
  FAILED: Type.Boolean({ default: true }),
  /** Confirm a refund (`emails/payment-refunded`). Default: `true`. */
  REFUNDED: Type.Boolean({ default: true }),
  /** Ask the customer to confirm a payment their bank holds, i.e. a renewal needing 3D Secure
   * (`emails/payment-action-required`). Default: `true`. */
  ACTION_REQUIRED: Type.Boolean({ default: true }),
  /** Confirm a canceled subscription (`emails/subscription-canceled`). Default: `true`. */
  SUBSCRIPTION_CANCELED: Type.Boolean({ default: true }),
  /** Tell the customer the trial of a subscription ends soon (`emails/subscription-trial-ending`). Default: `true`. */
  TRIAL_ENDING: Type.Boolean({ default: true })
});
