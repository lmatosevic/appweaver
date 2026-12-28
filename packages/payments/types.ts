/** The state of a payment. Only `succeeded` and `canceled` are final: a failed attempt may be tried again. */
export type PaymentStatus =
  | 'pending'
  | 'requiresAction'
  | 'processing'
  | 'authorized'
  | 'succeeded'
  | 'failed'
  | 'canceled';

/** The state of a subscription. */
export type SubscriptionStatus =
  | 'incomplete'
  | 'trialing'
  | 'active'
  | 'pastDue'
  | 'unpaid'
  | 'paused'
  | 'canceled';

/** The state of an invoice of a subscription. */
export type InvoiceStatus =
  | 'draft'
  | 'open'
  | 'paid'
  | 'uncollectible'
  | 'void';

/** A movement of money of a payment, an entry of its ledger. */
export type TransactionType =
  | 'authorization'
  | 'capture'
  | 'charge'
  | 'refund'
  | 'dispute';

/** The state of a ledger entry, `won` and `lost` for a closed dispute. */
export type TransactionStatus =
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | 'won'
  | 'lost';

/** When the money of a payment is taken: at once, or later with `capturePayment`. */
export type CaptureMethod = 'automatic' | 'manual';

/** The period of a recurring price. */
export type PlanInterval = 'day' | 'week' | 'month' | 'year';

/**
 * What the client does next to complete a payment: nothing, confirm it with the client library of the gateway (the
 * card form and 3D Secure), or follow a redirect to a page of the gateway.
 */
export type PaymentNextAction =
  | { type: 'none' }
  | { type: 'confirm'; clientSecret: string; publicKey?: string }
  | { type: 'redirect'; url: string };

/** What a gateway can do, checked before a call it does not support (`PAYMENT_CAPABILITY_UNSUPPORTED`). */
export type PaymentCapability =
  | 'checkout'
  | 'manualCapture'
  | 'savedMethods'
  | 'subscriptions'
  | 'portal'
  | 'prices';

/** The metadata of a record, sent to the gateway with it. */
export type PaymentMetadata = Record<string, string>;

/** A gateway of the `payments.gateways` config, completed with the defaults of the `payments` config. */
export type GatewayConfig = {
  /** The name of the gateway, stored with its records */
  name: string;
  driver: string;
  timeout: number;
  maxRetries: number;
  countries: string[];
  currencies: string[];
  secretKey?: string;
  publicKey?: string;
  webhookSecret?: string;
  apiVersion?: string;
  apiUrl?: string;
};

export type GatewayCustomerInput = {
  email?: string;
  name?: string;
  locale?: string;
  metadata?: PaymentMetadata;
};

export type GatewayCustomer = {
  id: string;
  email?: string;
  name?: string;
};

/** A payment method as its gateway describes it, never the number of a card. */
export type GatewayPaymentMethod = {
  id: string;
  /** The kind of the method, i.e. `card` */
  type: string;
  customerId?: string;
  brand?: string;
  last4?: string;
  expMonth?: number;
  expYear?: number;
  fingerprint?: string;
  country?: string;
};

export type GatewayPaymentInput = {
  /** The amount in the minor units of the currency */
  amount: number;
  /** The ISO 4217 code of the currency, in upper case */
  currency: string;
  captureMethod: CaptureMethod;
  /** Sent with the request, so a retry of it never charges twice */
  idempotencyKey: string;
  customerId?: string;
  /** A saved payment method to charge */
  paymentMethodId?: string;
  /** Charge the saved method while the customer is away, i.e. a renewal the application runs */
  offSession?: boolean;
  /** Save the payment method of the payment for later ones */
  savePaymentMethod?: boolean;
  description?: string;
  /** The text on the statement of the customer */
  statementDescriptor?: string;
  /** Where the gateway sends the customer back after a redirect, i.e. of their bank */
  returnUrl?: string;
  receiptEmail?: string;
  metadata?: PaymentMetadata;
};

/** A payment as its gateway holds it, with the amounts in minor units. */
export type GatewayPayment = {
  id: string;
  status: PaymentStatus;
  amount: number;
  currency: string;
  amountCaptured: number;
  amountRefunded: number;
  livemode: boolean;
  nextAction: PaymentNextAction;
  metadata: PaymentMetadata;
  customerId?: string;
  paymentMethodId?: string;
  paymentMethod?: GatewayPaymentMethod;
  /** The ID of the charge of the payment, the reference of its ledger entry */
  chargeId?: string;
  /** The fee the gateway takes, once it is known */
  fee?: number;
  failureCode?: string;
  failureMessage?: string;
  receiptUrl?: string;
  subscriptionId?: string;
  invoiceId?: string;
};

export type GatewayRefundInput = {
  /** The ID of the payment at the gateway */
  paymentId: string;
  idempotencyKey: string;
  /** The amount in minor units, the whole remainder when left out */
  amount?: number;
  /** The ISO 4217 code of the currency of the amount, the one of the payment, in upper case */
  currency?: string;
  reason?: string;
  metadata?: PaymentMetadata;
};

export type GatewayRefund = {
  id: string;
  paymentId: string;
  amount: number;
  currency: string;
  status: TransactionStatus;
  reason?: string;
  failureReason?: string;
};

export type GatewayDispute = {
  id: string;
  paymentId: string;
  amount: number;
  currency: string;
  /** `pending` while it is open */
  status: TransactionStatus;
  reason?: string;
};

export type GatewayCheckoutInput = {
  mode: 'payment' | 'subscription';
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
  customerId?: string;
  /** The payment of the checkout, for the `payment` mode */
  amount?: number;
  currency?: string;
  captureMethod?: CaptureMethod;
  /** The name of what is paid for, shown on the page of the gateway */
  description?: string;
  /** The price of the plan at the gateway, for the `subscription` mode */
  priceId?: string;
  quantity?: number;
  trialDays?: number;
  locale?: string;
  metadata?: PaymentMetadata;
};

/** A hosted checkout page of a gateway. */
export type GatewayCheckout = {
  id: string;
  status: 'open' | 'complete' | 'expired';
  /** The page the customer pays on, while it is open */
  url?: string;
  customerId?: string;
  paymentId?: string;
  subscriptionId?: string;
  metadata?: PaymentMetadata;
};

/** The flow saving a payment method without a payment. */
export type GatewaySetup = {
  id: string;
  status: 'pending' | 'succeeded' | 'canceled';
  nextAction: PaymentNextAction;
  paymentMethodId?: string;
};

export type GatewaySubscriptionInput = {
  customerId: string;
  priceId: string;
  idempotencyKey: string;
  quantity?: number;
  trialDays?: number;
  /** A saved payment method to charge, the default one of the customer when left out */
  paymentMethodId?: string;
  metadata?: PaymentMetadata;
};

export type GatewaySubscriptionUpdate = {
  priceId?: string;
  quantity?: number;
  /** Charge or credit the difference for the rest of the period */
  prorate?: boolean;
  cancelAtPeriodEnd?: boolean;
  paymentMethodId?: string;
  metadata?: PaymentMetadata;
};

export type GatewaySubscription = {
  id: string;
  status: SubscriptionStatus;
  customerId: string;
  priceId: string;
  quantity: number;
  cancelAtPeriodEnd: boolean;
  livemode: boolean;
  /** How the client confirms the first payment of a subscription that is `incomplete` */
  nextAction: PaymentNextAction;
  metadata: PaymentMetadata;
  currentPeriodStart?: Date;
  currentPeriodEnd?: Date;
  trialEnd?: Date;
  canceledAt?: Date;
  endedAt?: Date;
  latestInvoiceId?: string;
};

export type GatewayInvoice = {
  id: string;
  status: InvoiceStatus;
  customerId: string;
  amountDue: number;
  amountPaid: number;
  currency: string;
  attemptCount: number;
  livemode: boolean;
  subscriptionId?: string;
  /** The payment collecting the invoice */
  paymentId?: string;
  number?: string;
  periodStart?: Date;
  periodEnd?: Date;
  nextAttemptAt?: Date;
  hostedUrl?: string;
  pdfUrl?: string;
};

/** A recurring price of a gateway, synchronized into the plans. */
export type GatewayPrice = {
  id: string;
  amount: number;
  currency: string;
  interval: PlanInterval;
  intervalCount: number;
  active: boolean;
  /** The stable key of the price, the key of its plan */
  key?: string;
  name?: string;
  trialDays?: number;
};

/** What a webhook event of a gateway is about, normalized by its driver. */
export type GatewayEventData =
  | { kind: 'payment'; payment: GatewayPayment }
  | { kind: 'refund'; refund: GatewayRefund }
  | { kind: 'dispute'; dispute: GatewayDispute }
  | {
      kind: 'paymentMethod';
      paymentMethod: GatewayPaymentMethod;
      detached?: boolean;
    }
  | {
      kind: 'subscription';
      subscription: GatewaySubscription;
      trialWillEnd?: boolean;
    }
  | { kind: 'invoice'; invoice: GatewayInvoice }
  | { kind: 'checkout'; checkout: GatewayCheckout }
  | { kind: 'customer'; customerId: string; deleted: true }
  /** An event the module does nothing with */
  | { kind: 'ignored' };

/** A verified webhook event of a gateway. */
export type GatewayEvent = {
  /** The ID of the event at the gateway, received once */
  id: string;
  /** The type of the event as the gateway names it, i.e. `payment_intent.succeeded` */
  type: string;
  occurredAt: Date;
  livemode: boolean;
  data: GatewayEventData;
};

/** The headers of a webhook request. */
export type WebhookHeaders = Record<string, string | string[] | undefined>;

/** The customer of a gateway and the user it belongs to. */
export type PaymentCustomerRecord = {
  id: string;
  provider: string;
  providerCustomerId: string;
  userId: string | null;
  email: string | null;
  name: string | null;
  locale: string | null;
  defaultPaymentMethodId: string | null;
  deletedAtProvider: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentMethodRecord = {
  id: string;
  provider: string;
  providerPaymentMethodId: string;
  customerId: string;
  userId: string | null;
  type: string;
  brand: string | null;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
  fingerprint: string | null;
  country: string | null;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentRecord = {
  id: string;
  provider: string;
  providerPaymentId: string | null;
  providerCheckoutId: string | null;
  status: PaymentStatus;
  amount: number;
  currency: string;
  amountCaptured: number;
  amountRefunded: number;
  captureMethod: CaptureMethod;
  disputed: boolean;
  livemode: boolean;
  userId: string | null;
  /** The address the payment was created with, receiving its emails when it has no customer */
  email: string | null;
  customerId: string | null;
  paymentMethodId: string | null;
  subscriptionId: string | null;
  description: string | null;
  /** What the payment is for in the application, i.e. the ID of an order */
  reference: string | null;
  referenceType: string | null;
  idempotencyKey: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  receiptUrl: string | null;
  metadata: PaymentMetadata | null;
  paidAt: Date | null;
  canceledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentTransactionRecord = {
  id: string;
  provider: string;
  providerTransactionId: string;
  paymentId: string;
  type: TransactionType;
  status: TransactionStatus;
  amount: number;
  currency: string;
  fee: number | null;
  reason: string | null;
  failureReason: string | null;
  occurredAt: Date;
  createdAt: Date;
};

export type PaymentPlanRecord = {
  id: string;
  key: string;
  provider: string;
  providerPriceId: string;
  name: string | null;
  amount: number;
  currency: string;
  interval: PlanInterval;
  intervalCount: number;
  trialDays: number | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentSubscriptionRecord = {
  id: string;
  provider: string;
  providerSubscriptionId: string | null;
  status: SubscriptionStatus;
  userId: string | null;
  customerId: string;
  planId: string | null;
  planKey: string | null;
  providerPriceId: string;
  quantity: number;
  cancelAtPeriodEnd: boolean;
  livemode: boolean;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  trialEnd: Date | null;
  canceledAt: Date | null;
  endedAt: Date | null;
  pastDueAt: Date | null;
  idempotencyKey: string | null;
  checkout: boolean;
  metadata: PaymentMetadata | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentInvoiceRecord = {
  id: string;
  provider: string;
  providerInvoiceId: string;
  status: InvoiceStatus;
  subscriptionId: string | null;
  customerId: string | null;
  userId: string | null;
  paymentId: string | null;
  number: string | null;
  amountDue: number;
  amountPaid: number;
  currency: string;
  attemptCount: number;
  periodStart: Date | null;
  periodEnd: Date | null;
  nextAttemptAt: Date | null;
  hostedUrl: string | null;
  pdfUrl: string | null;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** A webhook event received from a gateway, the inbox processing each one once. */
export type PaymentWebhookEventRecord = {
  id: string;
  provider: string;
  providerEventId: string;
  type: string;
  kind: string;
  status: 'received' | 'processed' | 'failed' | 'ignored';
  attempts: number;
  livemode: boolean;
  lastError: string | null;
  /** Until when the worker running it holds the record, `null` when none does */
  leasedUntil: Date | null;
  payload: GatewayEventData | null;
  occurredAt: Date;
  processedAt: Date | null;
  createdAt: Date;
};

/** The events of the payments the application listens to with `onPaymentEvent`. */
export type PaymentEventType =
  | 'payment.succeeded'
  | 'payment.failed'
  | 'payment.requiresAction'
  | 'payment.authorized'
  | 'payment.canceled'
  | 'payment.amountMismatch'
  | 'refund.succeeded'
  | 'refund.failed'
  | 'dispute.opened'
  | 'dispute.closed'
  | 'paymentMethod.attached'
  | 'paymentMethod.detached'
  | 'subscription.created'
  | 'subscription.updated'
  | 'subscription.pastDue'
  | 'subscription.canceled'
  | 'subscription.trialWillEnd'
  | 'invoice.paid'
  | 'invoice.paymentFailed';

/** An event of the payments as it is stored: written with the change it tells of, then delivered to the handlers. */
export type PaymentEventRecord = {
  id: string;
  type: PaymentEventType;
  provider: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  userId: string | null;
  paymentId: string | null;
  transactionId: string | null;
  paymentMethodId: string | null;
  subscriptionId: string | null;
  invoiceId: string | null;
  lastError: string | null;
  /** Until when the worker running it holds the record, `null` when none does */
  leasedUntil: Date | null;
  deliveredAt: Date | null;
  createdAt: Date;
};

/** An event of the payments with the records it is about, as a handler of `onPaymentEvent` receives it. */
export type PaymentEvent = {
  /** The ID of the event, the same on every delivery of it */
  id: string;
  type: PaymentEventType;
  /** The name of the gateway of the records */
  gateway: string;
  userId: string | null;
  createdAt: Date;
  customer?: PaymentCustomerRecord;
  payment?: PaymentRecord;
  /** The refund or the dispute of the payment */
  transaction?: PaymentTransactionRecord;
  paymentMethod?: PaymentMethodRecord;
  subscription?: PaymentSubscriptionRecord;
  invoice?: PaymentInvoiceRecord;
};
