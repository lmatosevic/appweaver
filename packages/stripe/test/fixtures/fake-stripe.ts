type Fields = Record<string, any>;

/** A request the fake server received. */
export type FakeStripeRequest = {
  method: string;
  path: string;
  /** The query of a `GET` request, the form of any other one */
  body: Fields;
  headers: Record<string, string>;
};

/** An answer the next request receives instead of the one of the fake account. */
export type FakeStripeAnswer = {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
};

/** A saved card of the fake account refused when charged. */
export const DECLINED_CARD = 'pm_card_declined';

/** A saved card of the fake account whose payments wait for the customer. */
export const ACTION_CARD = 'pm_card_action';

const NOW = 1_780_000_000;
const MONTH = 30 * 86_400;

/** Parses the bracketed keys of a Stripe form, the entries of an array under their indexes. */
function parseForm(text: string): Fields {
  const result: Fields = {};
  for (const [name, value] of new URLSearchParams(text)) {
    const keys = name.replace(/]/g, '').split('[');
    let node = result;
    keys.forEach((key, index) => {
      if (index === keys.length - 1) {
        node[key] = value;
      } else {
        node = node[key] ??= {};
      }
    });
  }
  return result;
}

class StripeFailure extends Error {
  constructor(
    readonly status: number,
    readonly error: Fields
  ) {
    super(error.message);
  }
}

const missing = (what: string, id: string) =>
  new StripeFailure(404, {
    type: 'invalid_request_error',
    code: 'resource_missing',
    message: `No such ${what}: '${id}'`,
    param: 'id'
  });

const invalid = (message: string, param?: string) =>
  new StripeFailure(400, { type: 'invalid_request_error', message, param });

const list = (data: unknown[], url: string) => ({
  object: 'list',
  data,
  has_more: false,
  url
});

/**
 * A fake Stripe account behind a mocked `fetch`, holding what the requests of the SDK create: a payment confirmed
 * with a saved card is paid at once ({@link DECLINED_CARD} is refused, {@link ACTION_CARD} waits for the customer),
 * a subscription of a customer with a card is active, and an idempotency key answers its first response again.
 */
export class FakeStripe {
  requests: FakeStripeRequest[] = [];
  answers: FakeStripeAnswer[] = [];
  /** An error the next request is rejected with, like a broken connection */
  networkError?: Error;

  readonly customers = new Map<string, Fields>();
  readonly methods = new Map<string, Fields>();
  readonly intents = new Map<string, Fields>();
  readonly charges = new Map<string, Fields>();
  readonly sessions = new Map<string, Fields>();
  readonly subscriptions = new Map<string, Fields>();
  readonly invoices = new Map<string, Fields>();
  readonly prices = new Map<string, Fields>();

  private readonly responses = new Map<string, unknown>();
  private sequence = 0;

  fetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const method = init?.method ?? 'GET';
    const headers = Object.fromEntries(
      new Headers(init?.headers as HeadersInit).entries()
    );
    const body = parseForm(
      method === 'GET'
        ? url.search.slice(1)
        : typeof init?.body === 'string'
          ? init.body
          : ''
    );
    this.requests.push({ method, path: url.pathname, body, headers });

    if (this.networkError) {
      const error = this.networkError;
      this.networkError = undefined;
      throw error;
    }
    const answer = this.answers.shift();
    if (answer) {
      return this.respond(answer.status, answer.body ?? {}, answer.headers);
    }
    const key = headers['idempotency-key'];
    if (key && this.responses.has(key)) {
      return this.respond(200, this.responses.get(key));
    }
    try {
      const result = this.route(method, url.pathname.replace('/v1/', ''), body);
      if (key) {
        this.responses.set(key, result);
      }
      return this.respond(200, result);
    } catch (e) {
      if (e instanceof StripeFailure) {
        return this.respond(e.status, { error: e.error });
      }
      throw e;
    }
  });

  /** The last request of a method and a path ending. */
  last(method: string, path: string): FakeStripeRequest {
    return this.requests
      .filter(
        (request) => request.method === method && request.path.endsWith(path)
      )
      .at(-1)!;
  }

  /** Saves a card to a customer, as Stripe.js does with a SetupIntent. */
  attachCard(customerId: string, card: Fields = {}): string {
    const id = this.id('pm');
    this.methods.set(id, {
      id,
      object: 'payment_method',
      type: 'card',
      customer: customerId,
      card: {
        brand: 'visa',
        last4: '4242',
        exp_month: 12,
        exp_year: 2031,
        fingerprint: 'fp_4242',
        country: 'US',
        ...card
      }
    });
    return id;
  }

  /** Adds a recurring price of a product to the account. */
  addPrice(price: Fields = {}): Fields {
    const id = price.id ?? this.id('price');
    const added = {
      id,
      object: 'price',
      active: true,
      currency: 'usd',
      unit_amount: 1000,
      lookup_key: null,
      nickname: null,
      type: 'recurring',
      recurring: {
        interval: 'month',
        interval_count: 1,
        trial_period_days: null
      },
      product: { id: 'prod_1', object: 'product', name: 'Pro plan' },
      ...price
    };
    this.prices.set(id, added);
    return added;
  }

  /** The payload of a webhook event about an object. */
  event(type: string, object: Fields, fields: Fields = {}): string {
    return JSON.stringify({
      id: this.id('evt'),
      object: 'event',
      api_version: '2026-11-18.endive',
      type,
      created: NOW,
      livemode: false,
      data: { object },
      ...fields
    });
  }

  /** A PaymentIntent as the API returns it, its charge and payment method expanded on request. */
  intent(id: string, expand: boolean = true): Fields {
    const intent = this.find(this.intents, id, 'payment_intent');
    if (!expand) {
      return { ...intent };
    }
    const charge = this.charges.get(intent.latest_charge);
    return {
      ...intent,
      latest_charge: charge ? { ...charge } : null,
      payment_method: this.methods.get(intent.payment_method)
        ? { ...this.methods.get(intent.payment_method) }
        : intent.payment_method
    };
  }

  /** A subscription as the API returns it, its latest invoice expanded. */
  subscription(id: string): Fields {
    const subscription = this.find(this.subscriptions, id, 'subscription');
    return {
      ...subscription,
      latest_invoice: this.invoices.get(subscription.latest_invoice) ?? null
    };
  }

  private respond(
    status: number,
    body: unknown,
    headers: Record<string, string> = {}
  ): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: {
        'content-type': 'application/json',
        'request-id': `req_${this.requests.length}`,
        ...headers
      }
    });
  }

  private id(prefix: string): string {
    return `${prefix}_test_${++this.sequence}`;
  }

  private find(records: Map<string, Fields>, id: string, what: string): Fields {
    const record = records.get(id);
    if (!record) {
      throw missing(what, id);
    }
    return record;
  }

  private route(method: string, path: string, body: Fields): unknown {
    // The sessions of the checkout and of the portal are a resource of two segments
    const [resource, id, action] = path
      .replace(/^(checkout|billing_portal)\/sessions/, '$1_sessions')
      .split('/');
    const expand = Object.values(body.expand ?? {}).length > 0;
    switch (
      `${method} ${resource}${id ? '/:id' : ''}${action ? `/${action}` : ''}`
    ) {
      case 'POST customers':
        return this.saveCustomer(this.id('cus'), body);
      case 'POST customers/:id':
        this.find(this.customers, id, 'customer');
        return this.saveCustomer(id, body);
      case 'DELETE customers/:id':
        this.find(this.customers, id, 'customer');
        this.customers.delete(id);
        return { id, object: 'customer', deleted: true };
      case 'POST payment_intents':
        return this.createIntent(body);
      case 'GET payment_intents/:id':
        return this.intent(id, expand);
      case 'POST payment_intents/:id/capture':
        return this.captureIntent(id, body);
      case 'POST payment_intents/:id/cancel':
        return this.cancelIntent(id);
      case 'POST refunds':
        return this.createRefund(body);
      case 'POST checkout_sessions':
        return this.createSession(body);
      case 'GET checkout_sessions/:id':
        return { ...this.find(this.sessions, id, 'checkout.session') };
      case 'POST checkout_sessions/:id/expire':
        return {
          ...Object.assign(this.find(this.sessions, id, 'checkout.session'), {
            status: 'expired',
            url: null
          })
        };
      case 'POST setup_intents': {
        this.find(this.customers, body.customer, 'customer');
        const setupId = this.id('seti');
        return {
          id: setupId,
          object: 'setup_intent',
          status: 'requires_payment_method',
          client_secret: `${setupId}_secret`,
          customer: body.customer,
          payment_method: null,
          usage: body.usage
        };
      }
      case 'GET payment_methods':
        return list(
          [...this.methods.values()].filter(
            (entry) => entry.customer === body.customer
          ),
          '/v1/payment_methods'
        );
      case 'POST payment_methods/:id/detach': {
        const detached = this.find(this.methods, id, 'payment_method');
        detached.customer = null;
        return { ...detached };
      }
      case 'POST subscriptions':
        return this.createSubscription(body);
      case 'GET subscriptions/:id':
        return this.subscription(id);
      case 'POST subscriptions/:id':
        return this.updateSubscription(id, body);
      case 'DELETE subscriptions/:id': {
        const canceled = this.find(this.subscriptions, id, 'subscription');
        Object.assign(canceled, {
          status: 'canceled',
          canceled_at: NOW,
          ended_at: NOW
        });
        return { ...canceled };
      }
      case 'GET invoices/:id':
        return { ...this.find(this.invoices, id, 'invoice') };
      case 'GET invoice_payments': {
        const paymentId = body.payment?.payment_intent;
        return list(
          [...this.invoices.values()]
            .filter((invoice) =>
              invoice.payments.data.some(
                (entry: Fields) => entry.payment.payment_intent === paymentId
              )
            )
            .map((invoice) => ({
              id: `inpay_${invoice.id}`,
              object: 'invoice_payment',
              invoice
            })),
          '/v1/invoice_payments'
        );
      }
      case 'GET prices':
        return list([...this.prices.values()], '/v1/prices');
      case 'POST billing_portal_sessions':
        this.find(this.customers, body.customer, 'customer');
        return {
          id: this.id('bps'),
          object: 'billing_portal.session',
          customer: body.customer,
          return_url: body.return_url,
          url: `https://billing.stripe.test/session/${body.customer}`
        };
      case 'GET balance':
        return {
          object: 'balance',
          available: [],
          pending: [],
          livemode: false
        };
      default:
        throw new StripeFailure(404, {
          type: 'invalid_request_error',
          message: `Unrecognized request URL (${method}: /v1/${path}).`
        });
    }
  }

  private saveCustomer(id: string, body: Fields): Fields {
    const customer = this.customers.get(id) ?? {
      id,
      object: 'customer',
      email: null,
      name: null,
      metadata: {},
      invoice_settings: { default_payment_method: null }
    };
    Object.assign(customer, {
      email: body.email ?? customer.email,
      name: body.name ?? customer.name,
      metadata: { ...customer.metadata, ...body.metadata },
      invoice_settings: {
        ...customer.invoice_settings,
        ...body.invoice_settings
      },
      preferred_locales: Object.values(body.preferred_locales ?? {})
    });
    this.customers.set(id, customer);
    return { ...customer };
  }

  private newIntent(fields: Fields): Fields {
    const id = this.id('pi');
    const intent = {
      id,
      object: 'payment_intent',
      amount: 0,
      amount_received: 0,
      currency: 'usd',
      status: 'requires_payment_method',
      capture_method: 'automatic',
      client_secret: `${id}_secret`,
      customer: null,
      description: null,
      payment_method: null,
      latest_charge: null,
      last_payment_error: null,
      next_action: null,
      livemode: false,
      metadata: {},
      created: NOW,
      ...fields
    };
    this.intents.set(id, intent);
    return intent;
  }

  /** Charges the card of an intent, the way Stripe confirms it. */
  private confirm(intent: Fields, returnUrl?: string): void {
    if (intent.payment_method === DECLINED_CARD) {
      Object.assign(intent, {
        status: 'requires_payment_method',
        last_payment_error: {
          type: 'card_error',
          code: 'card_declined',
          decline_code: 'insufficient_funds',
          message: 'Your card has insufficient funds.'
        }
      });
      return;
    }
    if (intent.payment_method === ACTION_CARD) {
      Object.assign(intent, {
        status: 'requires_action',
        next_action: returnUrl
          ? {
              type: 'redirect_to_url',
              redirect_to_url: {
                url: `https://hooks.stripe.test/3ds/${intent.id}`,
                return_url: returnUrl
              }
            }
          : { type: 'use_stripe_sdk' }
      });
      return;
    }
    const manual = intent.capture_method === 'manual';
    const chargeId = this.id('ch');
    this.charges.set(chargeId, {
      id: chargeId,
      object: 'charge',
      amount: intent.amount,
      amount_refunded: 0,
      receipt_url: `https://pay.stripe.test/receipts/${chargeId}`,
      balance_transaction: manual
        ? null
        : {
            id: this.id('txn'),
            object: 'balance_transaction',
            currency: intent.currency,
            fee: 59
          }
    });
    Object.assign(intent, {
      status: manual ? 'requires_capture' : 'succeeded',
      amount_received: manual ? 0 : intent.amount,
      latest_charge: chargeId,
      last_payment_error: null,
      next_action: null
    });
  }

  private createIntent(body: Fields): Fields {
    if (!(Number(body.amount) > 0)) {
      throw invalid('Invalid positive integer', 'amount');
    }
    if (body.customer) {
      this.find(this.customers, body.customer, 'customer');
    }
    const intent = this.newIntent({
      amount: Number(body.amount),
      currency: body.currency,
      capture_method: body.capture_method ?? 'automatic',
      customer: body.customer ?? null,
      description: body.description ?? null,
      payment_method: body.payment_method ?? null,
      metadata: body.metadata ?? {}
    });
    if (body.confirm === 'true') {
      this.confirm(intent, body.return_url);
      if (intent.last_payment_error) {
        throw new StripeFailure(402, {
          ...intent.last_payment_error,
          payment_intent: this.intent(intent.id, false)
        });
      }
    }
    return this.intent(intent.id);
  }

  private captureIntent(id: string, body: Fields): Fields {
    const intent = this.find(this.intents, id, 'payment_intent');
    if (intent.status !== 'requires_capture') {
      throw invalid(
        `This PaymentIntent could not be captured because it has a status of ${intent.status}.`
      );
    }
    Object.assign(intent, {
      status: 'succeeded',
      amount_received: Number(body.amount_to_capture ?? intent.amount)
    });
    return this.intent(id);
  }

  private cancelIntent(id: string): Fields {
    const intent = this.find(this.intents, id, 'payment_intent');
    if (intent.status === 'succeeded' || intent.status === 'canceled') {
      throw invalid(
        `You cannot cancel this PaymentIntent because it has a status of ${intent.status}.`
      );
    }
    intent.status = 'canceled';
    return this.intent(id);
  }

  private createRefund(body: Fields): Fields {
    const intent = this.find(
      this.intents,
      body.payment_intent,
      'payment_intent'
    );
    const charge = this.charges.get(intent.latest_charge);
    const refundable = intent.amount_received - (charge?.amount_refunded ?? 0);
    const amount = Number(body.amount ?? refundable);
    if (!charge || amount <= 0 || amount > refundable) {
      throw invalid(
        'Refund amount is greater than the charge amount',
        'amount'
      );
    }
    charge.amount_refunded += amount;
    return {
      id: this.id('re'),
      object: 'refund',
      amount,
      currency: intent.currency,
      status: 'succeeded',
      payment_intent: intent.id,
      charge: charge.id,
      reason: null,
      metadata: body.metadata ?? {}
    };
  }

  private createSession(body: Fields): Fields {
    const id = this.id('cs');
    const session = {
      id,
      object: 'checkout.session',
      mode: body.mode,
      status: 'open',
      url: `https://checkout.stripe.test/c/pay/${id}`,
      success_url: body.success_url,
      cancel_url: body.cancel_url,
      customer: body.customer ?? null,
      payment_intent: null,
      subscription: null,
      metadata: body.metadata ?? {}
    };
    this.sessions.set(id, session);
    return { ...session };
  }

  private createSubscription(body: Fields): Fields {
    const customer = this.find(this.customers, body.customer, 'customer');
    const item = Object.values(body.items ?? {})[0] as Fields;
    const price = this.find(this.prices, item?.price, 'price');
    const quantity = Number(item.quantity ?? 1);
    const trialDays = Number(body.trial_period_days ?? 0);
    const id = this.id('sub');
    const end = NOW + (trialDays ? trialDays * 86_400 : MONTH);
    const subscription: Fields = {
      id,
      object: 'subscription',
      status: trialDays ? 'trialing' : 'incomplete',
      customer: customer.id,
      cancel_at_period_end: false,
      livemode: false,
      metadata: body.metadata ?? {},
      default_payment_method: body.default_payment_method ?? null,
      trial_end: trialDays ? end : null,
      canceled_at: null,
      ended_at: null,
      latest_invoice: null,
      items: {
        object: 'list',
        data: [
          {
            id: this.id('si'),
            object: 'subscription_item',
            price: { ...price },
            quantity,
            current_period_start: NOW,
            current_period_end: end
          }
        ]
      }
    };
    this.subscriptions.set(id, subscription);
    if (!trialDays) {
      const intent = this.newIntent({
        amount: price.unit_amount * quantity,
        currency: price.currency,
        customer: customer.id,
        payment_method:
          body.default_payment_method ??
          customer.invoice_settings.default_payment_method
      });
      if (intent.payment_method) {
        this.confirm(intent);
      }
      const paid = intent.status === 'succeeded';
      const invoiceId = this.id('in');
      this.invoices.set(invoiceId, {
        id: invoiceId,
        object: 'invoice',
        status: paid ? 'paid' : 'open',
        customer: customer.id,
        amount_due: intent.amount,
        amount_paid: paid ? intent.amount : 0,
        currency: price.currency,
        attempt_count: intent.payment_method ? 1 : 0,
        livemode: false,
        number: `TEST-${this.sequence}`,
        period_start: NOW,
        period_end: end,
        next_payment_attempt: null,
        hosted_invoice_url: `https://invoice.stripe.test/i/${invoiceId}`,
        invoice_pdf: `https://invoice.stripe.test/i/${invoiceId}/pdf`,
        confirmation_secret: paid
          ? null
          : { client_secret: intent.client_secret, type: 'payment_intent' },
        parent: {
          type: 'subscription_details',
          subscription_details: { subscription: id }
        },
        payments: {
          object: 'list',
          data: [
            {
              id: this.id('inpay'),
              payment: { type: 'payment_intent', payment_intent: intent.id }
            }
          ]
        }
      });
      subscription.latest_invoice = invoiceId;
      subscription.status = paid ? 'active' : 'incomplete';
    }
    return this.subscription(id);
  }

  private updateSubscription(id: string, body: Fields): Fields {
    const subscription = this.find(this.subscriptions, id, 'subscription');
    const change = Object.values(body.items ?? {})[0] as Fields | undefined;
    const item = subscription.items.data[0];
    if (change) {
      if (change.id !== item.id) {
        throw invalid(`No such subscription item: '${change.id}'`);
      }
      if (change.price) {
        item.price = { ...this.find(this.prices, change.price, 'price') };
      }
      item.quantity = Number(change.quantity ?? item.quantity);
    }
    Object.assign(subscription, {
      cancel_at_period_end:
        body.cancel_at_period_end === undefined
          ? subscription.cancel_at_period_end
          : body.cancel_at_period_end === 'true',
      default_payment_method:
        body.default_payment_method ?? subscription.default_payment_method,
      metadata: { ...subscription.metadata, ...body.metadata }
    });
    return this.subscription(id);
  }
}
