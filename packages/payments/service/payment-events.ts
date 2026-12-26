import {
  createLogger,
  ErrorCode,
  LIFECYCLE,
  OnInit,
  PaymentError,
  Queue,
  QueueJob
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { leaseEnd, leaseFree, withLease } from '@appweaver/core/internal';
import {
  paymentsConfig,
  paymentsSubscriptionsConfig,
  paymentsWebhooksConfig
} from '../config';
import { onFakePaymentEvent } from '../gateway/fake-gateway';
import { gatewayRegistry } from '../gateway/gateway-registry';
import { PaymentGateway } from '../gateway/payment-gateway';
import {
  GatewayEvent,
  GatewayEventData,
  PaymentEvent,
  PaymentEventRecord,
  PaymentWebhookEventRecord,
  WebhookHeaders
} from '../types';
import { countPaymentEvent, countWebhookEvent } from '../utils/telemetry';
import { sendPaymentEmail } from './payment-emails';
import { paymentEventHandlers } from './payment-handlers';
import {
  applyTransaction,
  isUniqueViolation,
  PaymentStore
} from './payment-store';
import {
  PAYMENT_METADATA_KEY,
  PaymentSync,
  SUBSCRIPTION_METADATA_KEY
} from './payment-sync';

const logger = createLogger('payments');

/** The name of the queue processing the webhook events and delivering the events of the payments. */
const PAYMENTS_QUEUE = 'payments';

/** A job of the `payments` queue: a received webhook event to process, or an event to deliver. */
type PaymentJob = { kind: 'webhook' | 'event'; id: string };

/** An object of a gateway to apply, with the ID of its record when the event names it. */
type Step = { data: GatewayEventData; recordId?: string };

/** The dates of the objects of a gateway, read back from the JSON of a stored event. */
const DATE_KEYS = new Set([
  'currentPeriodStart',
  'currentPeriodEnd',
  'trialEnd',
  'canceledAt',
  'endedAt',
  'periodStart',
  'periodEnd',
  'nextAttemptAt'
]);

/**
 * The inbox of the webhook events and the outbox of the events of the payments. A webhook request is verified,
 * stored once by the ID of its event and answered at once; a job of the `payments` queue then applies it to the
 * records, in one transaction with the events telling of the change, which other jobs deliver to the handlers of
 * `onPaymentEvent` and to the emails.
 */
export class PaymentEvents implements OnInit {
  static [LIFECYCLE] = true;

  /** @internal */
  private readonly _store = new PaymentStore();
  /** @internal */
  private readonly _sync = new PaymentSync(this._store);
  /** @internal */
  private readonly _registry = gatewayRegistry();
  /** @internal */
  private readonly _queue = inject(Queue).get<PaymentJob, void>(PAYMENTS_QUEUE);

  constructor() {
    this._queue.addWorker((job) => this.processJob(job), {
      concurrency: paymentsConfig.QUEUE_CONCURRENCY
    });
    this._queue.onFailed((job, error) => {
      logger.error(
        { err: error, job: job?.data },
        'Processing of a payment job failed'
      );
    });
  }

  /** Receives the events of the built-in `fake` gateway, which calls no webhook. */
  public onInit(): void {
    onFakePaymentEvent(async (gateway, event) => {
      const record = await this.receive(gateway, event, false);
      if (record) {
        await this.processWebhook(record.id);
      }
    });
  }

  /**
   * Receives a webhook request of a gateway: verifies its signature, stores its event and queues its processing.
   *
   * @param {string} gateway - The name of the gateway, the end of the URL of the request.
   * @param {Buffer} body - The body of the request as it was received.
   * @param {WebhookHeaders} headers - The headers of the request.
   * @return {Promise<PaymentWebhookEventRecord | null>} The stored event, `null` for one received before.
   * @throws {PaymentError} `PAYMENT_GATEWAY_UNKNOWN` for a gateway that is not configured, `PAYMENT_WEBHOOK_INVALID`
   * for a missing or wrong signature.
   */
  public async receiveWebhook(
    gateway: string,
    body: Buffer,
    headers: WebhookHeaders
  ): Promise<PaymentWebhookEventRecord | null> {
    const driver = await this._registry.gateway(gateway);
    let event: GatewayEvent;
    try {
      event = await driver.verifyWebhook(
        body,
        headers,
        paymentsWebhooksConfig.TOLERANCE
      );
    } catch (e) {
      countWebhookEvent(gateway, 'invalid');
      throw e;
    }
    return this.receive(gateway, event);
  }

  /**
   * Stores a verified event of a gateway once, by its ID, and queues its processing.
   *
   * @param {string} gateway - The name of the gateway.
   * @param {GatewayEvent} event - The event.
   * @param {boolean} [queue=true] - Queue the processing, `false` when the caller processes the event itself.
   * @return {Promise<PaymentWebhookEventRecord | null>} The stored event, `null` for one received before.
   */
  public async receive(
    gateway: string,
    event: GatewayEvent,
    queue: boolean = true
  ): Promise<PaymentWebhookEventRecord | null> {
    const ignored =
      event.data.kind === 'ignored' || !this.applies(event.data.kind);
    let record: PaymentWebhookEventRecord;
    try {
      record = await this._store.webhookEvents.create({
        provider: gateway,
        providerEventId: event.id,
        type: event.type,
        kind: event.data.kind,
        status: ignored ? 'ignored' : 'received',
        livemode: event.livemode,
        payload: ignored ? null : event.data,
        occurredAt: event.occurredAt
      });
    } catch (e) {
      if (!isUniqueViolation(e)) {
        throw e;
      }
      // The gateway sends an event again until it is answered: the first delivery is the one processed
      countWebhookEvent(gateway, 'duplicate');
      const existing = await this._store.webhookEvents.find({
        provider: gateway,
        providerEventId: event.id
      });
      if (existing?.status === 'received' && queue) {
        await this.enqueue('webhook', existing.id);
      }
      return null;
    }
    countWebhookEvent(gateway, ignored ? 'ignored' : 'received');
    if (!ignored && queue) {
      await this.enqueue('webhook', record.id);
    }
    return record;
  }

  /**
   * Applies a stored webhook event to the records, once: the object of the event is read from its gateway again
   * (`payments.webhooks.refetch`), so an event delivered late cannot move a record back, then applied in one
   * transaction with the events of the change.
   *
   * @param {string} id - The ID of the stored event.
   * @return {Promise<PaymentWebhookEventRecord | null>} The event, `null` for an unknown one.
   * @throws The error of the processing, which is tried again up to `payments.webhooks.maxAttempts` times.
   */
  public async processWebhook(
    id: string
  ): Promise<PaymentWebhookEventRecord | null> {
    const record = await this._store.webhookEvents.findById(id);
    if (!record || record.status !== 'received' || !record.payload) {
      return record;
    }
    const taken = await this._store.webhookEvents.updateWhere(
      { id, status: 'received', ...leaseFree() },
      { leasedUntil: leaseEnd() }
    );
    if (!taken) {
      // Another job or instance processes it
      return record;
    }
    const attempts = record.attempts + 1;
    try {
      const payload = record.payload;
      const events = await withLease(
        (leasedUntil) =>
          this._store.webhookEvents.updateWhere(
            { id, status: 'received' },
            { leasedUntil }
          ),
        async () => {
          const steps = await this.steps(record.provider, reviveDates(payload));
          return applyTransaction(async () => {
            const applied: PaymentEventRecord[] = [];
            for (const step of steps) {
              applied.push(...(await this.apply(record.provider, step)));
            }
            await this._store.webhookEvents.update(id, {
              status: 'processed',
              attempts,
              lastError: null,
              leasedUntil: null,
              processedAt: new Date()
            });
            return applied;
          });
        }
      );
      countWebhookEvent(record.provider, 'processed');
      await this.dispatch(events);
      return { ...record, status: 'processed', attempts };
    } catch (e) {
      const failed = attempts >= paymentsWebhooksConfig.MAX_ATTEMPTS;
      await this._store.webhookEvents.update(id, {
        status: failed ? 'failed' : 'received',
        attempts,
        lastError: errorMessage(e),
        leasedUntil: null
      });
      if (failed) {
        countWebhookEvent(record.provider, 'failed');
        logger.error(
          { err: e, gateway: record.provider, event: record.providerEventId },
          'Webhook event failed, replay it with the payments-replay task'
        );
      }
      throw e;
    }
  }

  /**
   * Processes a stored webhook event again, i.e. a failed one once its cause is fixed.
   *
   * @param {string} id - The ID of the stored event.
   * @return {Promise<PaymentWebhookEventRecord>} The processed event.
   * @throws {PaymentError} `PAYMENT_NOT_FOUND` for an unknown event.
   */
  public async replayWebhook(id: string): Promise<PaymentWebhookEventRecord> {
    const moved = await this._store.webhookEvents.updateWhere(
      { id, payload: { not: null } },
      { status: 'received', attempts: 0 }
    );
    const record = moved ? await this.processWebhook(id) : null;
    if (!record) {
      throw new PaymentError(
        ErrorCode.PaymentNotFound,
        `No webhook event '${id}' to replay`,
        { id }
      );
    }
    return record;
  }

  /**
   * Queues the delivery of events of the payments, once the transaction that wrote them is committed.
   *
   * @param {PaymentEventRecord[]} events - The stored events.
   */
  public async dispatch(events: PaymentEventRecord[]): Promise<void> {
    for (const event of events) {
      try {
        await this.enqueue('event', event.id);
      } catch (e) {
        // The event is stored: the maintenance job queues it again
        logger.warn(
          { err: e, event: event.id, type: event.type },
          'Payment event not queued, it is delivered by the next maintenance run'
        );
      }
    }
  }

  /**
   * Delivers a stored event to the handlers of `onPaymentEvent`, then sends its email.
   *
   * @param {string} id - The ID of the event.
   * @return {Promise<boolean>} `true` when the event was delivered by this call.
   * @throws The error of a handler, which has the event delivered again up to `payments.eventMaxAttempts` times.
   */
  public async deliver(id: string): Promise<boolean> {
    const record = await this._store.events.findById(id);
    if (!record || record.status !== 'pending') {
      return false;
    }
    const event = await this.load(record);
    const held = { id, status: 'pending' };
    const taken = await this._store.events.updateWhere(
      { ...held, ...leaseFree() },
      { leasedUntil: leaseEnd() }
    );
    if (!taken) {
      // The handlers of another job or instance run
      return false;
    }
    const attempts = record.attempts + 1;
    try {
      await withLease(
        (leasedUntil) => this._store.events.updateWhere(held, { leasedUntil }),
        async () => {
          for (const handler of paymentEventHandlers(record.type)) {
            await handler(event);
          }
        }
      );
    } catch (e) {
      const failed = attempts >= paymentsConfig.EVENT_MAX_ATTEMPTS;
      await this._store.events.update(id, {
        status: failed ? 'failed' : 'pending',
        attempts,
        lastError: errorMessage(e),
        leasedUntil: null
      });
      countPaymentEvent(record.type, failed ? 'failed' : 'retried');
      throw e;
    }
    const moved = await this._store.events.updateWhere(held, {
      status: 'delivered',
      attempts,
      lastError: null,
      leasedUntil: null,
      deliveredAt: new Date()
    });
    if (moved === 0) {
      return false;
    }
    countPaymentEvent(record.type, 'delivered');
    // The handlers ran: a failing email is logged, never a reason to run them again
    await sendPaymentEmail(event).catch((e) =>
      logger.error(
        { err: e, event: id, type: record.type },
        'Sending the email of a payment event failed'
      )
    );
    return true;
  }

  /**
   * Queues the stored work no job finished, i.e. after a crash or a queue that lost its jobs: the received webhook
   * events and the pending events of the payments older than a minute.
   *
   * @param {Date} now - The current time.
   * @param {number} limit - The most records of each kind to queue.
   * @return {Promise<number>} The number of queued jobs.
   */
  public async requeue(now: Date, limit: number): Promise<number> {
    const before = new Date(now.valueOf() - 60_000);
    const options = { orderBy: { createdAt: 'asc' as const }, take: limit };
    // Not the ones a job runs right now
    const webhooks = await this._store.webhookEvents.list(
      { status: 'received', createdAt: { lt: before }, ...leaseFree(now) },
      options
    );
    const events = await this._store.events.list(
      { status: 'pending', createdAt: { lt: before }, ...leaseFree(now) },
      options
    );
    for (const record of webhooks) {
      await this.enqueue('webhook', record.id);
    }
    for (const record of events) {
      await this.enqueue('event', record.id);
    }
    return webhooks.length + events.length;
  }

  /**
   * Deletes the processed webhook events and the delivered events of the payments older than their retention. The
   * failed ones are kept.
   *
   * @param {Date} now - The current time.
   * @return {Promise<number>} The number of deleted records.
   */
  public async prune(now: Date): Promise<number> {
    let deleted = 0;
    if (paymentsWebhooksConfig.RETENTION > 0) {
      deleted += await this._store.webhookEvents.deleteWhere({
        status: { in: ['processed', 'ignored'] },
        createdAt: {
          lt: new Date(now.valueOf() - paymentsWebhooksConfig.RETENTION)
        }
      });
    }
    if (paymentsConfig.EVENT_RETENTION > 0) {
      deleted += await this._store.events.deleteWhere({
        status: 'delivered',
        createdAt: {
          lt: new Date(now.valueOf() - paymentsConfig.EVENT_RETENTION)
        }
      });
    }
    return deleted;
  }

  /**
   * Loads the records an event is about.
   *
   * @param {PaymentEventRecord} record - The stored event.
   * @return {Promise<PaymentEvent>} The event as the handlers receive it.
   */
  public async load(record: PaymentEventRecord): Promise<PaymentEvent> {
    const store = this._store;
    const found = async <T>(
      id: string | null,
      find: (id: string) => Promise<T | null>
    ): Promise<T | undefined> =>
      id ? ((await find(id)) ?? undefined) : undefined;

    const payment = await found(record.paymentId, (id) =>
      store.payments.findById(id)
    );
    // The models of the subscriptions have no tables when they are off
    const subscriptions = paymentsSubscriptionsConfig.ENABLED;
    const subscription = await found(
      subscriptions
        ? (record.subscriptionId ?? payment?.subscriptionId ?? null)
        : null,
      (id) => store.subscriptions.findById(id)
    );
    const paymentMethod = await found(
      record.paymentMethodId ?? payment?.paymentMethodId ?? null,
      (id) => store.methods.findById(id)
    );
    const invoice = await found(subscriptions ? record.invoiceId : null, (id) =>
      store.invoices.findById(id)
    );
    const customer = await found(
      payment?.customerId ??
        subscription?.customerId ??
        paymentMethod?.customerId ??
        invoice?.customerId ??
        null,
      (id) => store.customers.findById(id)
    );
    return {
      id: record.id,
      type: record.type,
      gateway: record.provider,
      userId: record.userId,
      createdAt: record.createdAt,
      customer,
      payment,
      transaction: await found(record.transactionId, (id) =>
        store.transactions.findById(id)
      ),
      paymentMethod,
      subscription,
      invoice
    };
  }

  /** @internal */
  private async processJob(job: QueueJob<PaymentJob>): Promise<void> {
    if (job.data.kind === 'webhook') {
      await this.processWebhook(job.data.id);
    } else {
      await this.deliver(job.data.id);
    }
  }

  /** @internal */
  private async enqueue(kind: PaymentJob['kind'], id: string): Promise<void> {
    const attempts =
      kind === 'webhook'
        ? paymentsWebhooksConfig.MAX_ATTEMPTS
        : paymentsConfig.EVENT_MAX_ATTEMPTS;
    await this._queue.sendJob({ kind, id }, kind, {
      attempts,
      backoff: { type: 'exponential', delay: 2000 }
    });
  }

  /**
   * Reads the object of an event from its gateway, the state it has now, before any transaction: a completed
   * checkout becomes the subscription and the payment it created.
   *
   * @internal
   */
  private async steps(
    provider: string,
    data: GatewayEventData
  ): Promise<Step[]> {
    if (!this.applies(data.kind)) {
      return [];
    }
    const gateway = await this._registry.gateway(provider);
    const refetch = paymentsWebhooksConfig.REFETCH;
    switch (data.kind) {
      case 'payment': {
        const payment = refetch
          ? await gateway.getPayment(data.payment.id)
          : data.payment;
        return [
          ...(await this.subscriptionStep(
            provider,
            gateway,
            payment.subscriptionId
          )),
          { data: { ...data, payment } }
        ];
      }
      case 'subscription':
        return [
          {
            data: refetch
              ? {
                  ...data,
                  subscription: await gateway.getSubscription(
                    data.subscription.id
                  )
                }
              : data
          }
        ];
      case 'invoice': {
        const invoice = refetch
          ? await gateway.getInvoice(data.invoice.id)
          : data.invoice;
        return [
          ...(await this.subscriptionStep(
            provider,
            gateway,
            invoice.subscriptionId
          )),
          { data: { ...data, invoice } }
        ];
      }
      case 'checkout': {
        const checkout = refetch
          ? await gateway.getCheckout(data.checkout.id)
          : data.checkout;
        if (checkout.status !== 'complete') {
          return [{ data: { kind: 'checkout', checkout } }];
        }
        const steps: Step[] = [];
        if (checkout.subscriptionId && this.applies('subscription')) {
          steps.push({
            data: {
              kind: 'subscription',
              subscription: await gateway.getSubscription(
                checkout.subscriptionId
              )
            },
            recordId: checkout.metadata?.[SUBSCRIPTION_METADATA_KEY]
          });
        }
        if (checkout.paymentId) {
          const local = await this._store.payments.find({
            provider,
            providerCheckoutId: checkout.id
          });
          steps.push({
            data: {
              kind: 'payment',
              payment: await gateway.getPayment(checkout.paymentId)
            },
            recordId: local?.id ?? checkout.metadata?.[PAYMENT_METADATA_KEY]
          });
        }
        return steps;
      }
      default:
        return [{ data }];
    }
  }

  /**
   * The subscription of an invoice or a payment of a gateway that has no record yet, read to be applied first: the
   * events of a gateway arrive in any order, and an invoice or a payment applied before its subscription would never
   * be linked to it.
   *
   * @internal
   */
  private async subscriptionStep(
    provider: string,
    gateway: PaymentGateway,
    subscriptionId: string | undefined
  ): Promise<Step[]> {
    if (!subscriptionId || !this.applies('subscription')) {
      return [];
    }
    const known = await this._store.subscriptions.find({
      provider,
      providerSubscriptionId: subscriptionId
    });
    return known
      ? []
      : [
          {
            data: {
              kind: 'subscription',
              subscription: await gateway.getSubscription(subscriptionId)
            }
          }
        ];
  }

  /** Tells whether the objects of a kind are applied: the ones of the subscriptions only when they are on. @internal */
  private applies(kind: GatewayEventData['kind']): boolean {
    return (
      paymentsSubscriptionsConfig.ENABLED ||
      (kind !== 'subscription' && kind !== 'invoice')
    );
  }

  /** @internal */
  private async apply(
    provider: string,
    { data, recordId }: Step
  ): Promise<PaymentEventRecord[]> {
    switch (data.kind) {
      case 'checkout':
        return data.checkout.status === 'expired'
          ? this._sync.expireCheckout(provider, data.checkout)
          : [];
      case 'payment':
        return (await this._sync.applyPayment(provider, data.payment, recordId))
          .events;
      case 'subscription':
        return (
          await this._sync.applySubscription(provider, data.subscription, {
            recordId,
            trialWillEnd: data.trialWillEnd
          })
        ).events;
      default:
        return this._sync.apply(provider, data);
    }
  }
}

/** Reads the dates of a stored object of a gateway back from their JSON strings. */
function reviveDates<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(reviveDates) as T;
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        DATE_KEYS.has(key) && typeof entry === 'string'
          ? new Date(entry)
          : reviveDates(entry)
      ])
    ) as T;
  }
  return value;
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(
    0,
    1000
  );
}
