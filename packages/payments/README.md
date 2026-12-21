<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The online payments of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/payments" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/payments.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/payments.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/payments" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/payments.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/payments.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/payments` takes the online payments of an [Appweaver](https://github.com/lmatosevic/appweaver) application
through its payment gateways, a module enabled by installing it (it requires `@appweaver/data`):

- **one-time payments**, confirmed by the client with the library of the gateway (the card form and 3D Secure), paid
  on a hosted checkout page, or charged to a saved payment method, with authorizations captured later, cancellations
  and partial refunds
- **recurring payments**: the plans read from the recurring prices of the gateways, the subscriptions of the users to
  them, their trials, renewals, invoices, plan changes and the customer portal
- the signed **webhooks** of the gateways, each event received once, read again from its gateway and applied in a
  transaction, and a reconciliation job catching the ones never received
- the **events** of the payments, stored with the change they tell of and delivered at least once to the handlers of
  `onPaymentEvent`
- the **emails** of the payments (receipt, failed payment, refund, confirmation asked by the bank, canceled
  subscription, trial ending), with default templates and translations an application overrides

A card never reaches the application, the amounts are integers in the minor units of their currency (`1999` for
19.99 USD, stored in `BigInt` columns), and every write to a gateway carries an idempotency key. A gateway is an
account at a payment provider, reached by a driver: `stripe` of
[`@appweaver/stripe`](https://www.npmjs.com/package/@appweaver/stripe), or the built-in `fake` gateway of development
and tests. Several gateways run at once, i.e. one per legal entity, and each payment is routed by its country and
currency.

## Installation

```sh
npm install @appweaver/payments @appweaver/stripe
```

or `weaver module add payments` in a project created with `@appweaver/create`. Then generate the Prisma client and
migrate the database (`weaver generate`, `weaver migration new add_payments`, which the command prints as its
next steps) for the models of the module (`PaymentCustomer`, `PaymentMethod`, `Payment`, `PaymentTransaction`,
`PaymentPlan`, `PaymentSubscription`, `PaymentInvoice`, `PaymentEvent`, `PaymentWebhookEvent`).

## Configuration

The gateways are named in `payments.gateways`, each property also an environment variable
(`PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY`). The name of a gateway is stored with its records and ends the URL of its
webhooks:

```json
{
  "config": {
    "payments": {
      "currency": "EUR",
      "defaultGateway": "stripe",
      "gateways": {
        "stripe": {
          "secretKey": "sk_live_...",
          "publicKey": "pk_live_...",
          "webhookSecret": "whsec_..."
        },
        "stripeUs": {
          "driver": "stripe",
          "secretKey": "sk_live_...",
          "webhookSecret": "whsec_...",
          "countries": ["US", "CA"]
        }
      }
    }
  }
}
```

| Key             | Description                                                                                |
| --------------- | ------------------------------------------------------------------------------------------ |
| `driver`        | The driver of the gateway, the name of the gateway by default (`stripe`)                   |
| `secretKey`     | The secret API key of the account                                                          |
| `publicKey`     | The public key the clients confirm the payments with, returned with every `confirm` action |
| `webhookSecret` | The signing secret of the webhook endpoint of the gateway                                  |
| `countries`     | The countries (ISO 3166-1 alpha-2) whose payments the gateway takes                        |
| `currencies`    | The currencies (ISO 4217) the gateway takes when no country selects one                    |
| `apiVersion`    | The version of the provider API, the one the driver is built for by default                |
| `apiUrl`        | The base URL of the provider API, i.e. of a mock server                                    |
| `timeout`       | The timeout of a request, `payments.timeout` by default                                    |
| `maxRetries`    | The retries of a failed request, `payments.maxRetries` by default                          |

The gateway of a payment is the one it names, else the one `setPaymentGatewayResolver` returns, else the first whose
`countries` hold the country of the payment, else the first whose `currencies` hold its currency, else
`payments.defaultGateway`. The other sections are `payments.webhooks` (tolerance, body size, retention),
`payments.routes` (the REST routes, off by default), `payments.subscriptions` (grace period, proration) and
`payments.emails` (a switch per email).

An application taking one-time payments only sets `payments.subscriptions.enabled: false` before its first
`weaver generate`: the plan, subscription and invoice models then get no tables, the `SubscriptionsService` fails
with `PAYMENT_SUBSCRIPTIONS_DISABLED`, and the routes and webhook events of the subscriptions are left out.

Point the webhook endpoint of each account to `https://<host>/payments/webhooks/<gateway>`, i.e.
`/payments/webhooks/stripe` and `/payments/webhooks/stripeUs` above. The route is always registered, verifies the
signature against the `webhookSecret` of its gateway, and answers once the event is stored.

## Usage

```ts
import { inject } from '@appweaver/core';
import {
  onPaymentEvent,
  PaymentsService,
  SubscriptionsService
} from '@appweaver/payments';

const payments = inject(PaymentsService);

// A payment the client confirms with the library of the gateway
const { payment, nextAction } = await payments.createPayment({
  amount: 1999,
  currency: 'EUR',
  userId: user.id,
  email: user.email,
  country: 'DE',
  reference: String(order.id),
  referenceType: 'order',
  idempotencyKey: `order-${order.id}`
});
// nextAction: { type: 'confirm', clientSecret, publicKey } | { type: 'redirect', url } | { type: 'none' }

// Or a hosted checkout page, the customer sent back to `payments.successUrl`
const checkout = await payments.createCheckout({
  amount: 1999,
  userId: user.id,
  description: `Order ${order.id}`
});

await payments.refundPayment(payment.id, {
  amount: 500,
  reason: 'Damaged item'
});

// The order is paid when the gateway says so, never when the client does
onPaymentEvent('payment.succeeded', async ({ payment }) => {
  await orders.markPaid(payment!.reference!);
});

const subscriptions = inject(SubscriptionsService);
await subscriptions.syncPlans(); // or `weaver run payments-sync-plans`
const { subscription } = await subscriptions.subscribe({
  userId: user.id,
  email: user.email,
  plan: 'pro-monthly'
});
if (await subscriptions.isActive(user.id, 'pro-monthly')) {
  // ...
}
await subscriptions.cancel(subscription.id); // at the end of the paid period
```

An amount is never taken from a request of a client: the application computes it and creates the payment. With
`payments.routes.enabled` the module registers the routes of the records of the signed-in user (payments, payment
methods, subscriptions, invoices, plans), of saving a card, subscribing to a plan and the customer portal, and the
refund, capture and cancel routes of `payments.routes.adminRoles`. The client generated by
[`@appweaver/client`](https://www.npmjs.com/package/@appweaver/client) calls them with `client.payments`:

```ts
const { subscription, nextAction } = await client.payments.subscribe({
  plan: 'pro-monthly'
});
const { url } = await client.payments.portal();
```

### Emails

With a mailer, the customer receives an email for a paid, failed or refunded payment, a payment their bank asks them
to confirm, a canceled subscription and a trial about to end. The module ships the templates (`emails/payment-receipt`,
`emails/payment-failed`, `emails/payment-refunded`, `emails/payment-action-required`, `emails/subscription-canceled`,
`emails/subscription-trial-ending`) and the English translations (`emails.payments.*`); a template or a translation
key of the application with the same name replaces the one of the module, and each email has its switch in
`payments.emails`.

### The fake gateway

Without a configured gateway the payments go through the built-in `fake` gateway, which calls no provider and moves no
money, and is never available in production. A payment charged to a saved payment method is paid at once, any other
one waits for `confirmPayment`, standing for the customer:

```ts
import { FakePaymentGateway, PaymentsService } from '@appweaver/payments';

const gateway = (await inject(PaymentsService).gateway(
  'fake'
)) as FakePaymentGateway;
const { payment } = await payments.createPayment({ amount: 1999, userId: 1 });

await gateway.confirmPayment(payment.providerPaymentId!); // or 'failed', 'requiresAction'
```

Its events are processed like the webhooks of a real gateway, and its checkout page is
`/payments/fake/checkout/<gateway>/<id>`. A driver of another provider extends `PaymentGateway` and is tested with
`testPaymentGatewayContract` of `@appweaver/testing`.

## Documentation

- [Payments reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/payments.md) – the gateways, the payments, the subscriptions, the webhooks, the events and the emails in full
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
