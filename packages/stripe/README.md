<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The Stripe payment gateway of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/stripe" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/stripe.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/stripe.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/stripe" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/stripe.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/stripe.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/stripe` is the Stripe driver of the payments of [Appweaver](https://github.com/lmatosevic/appweaver), a
module enabled by installing it (it requires `@appweaver/payments`), which provides the `stripe` `PaymentGateway`
provider on the official [Stripe SDK](https://www.npmjs.com/package/stripe):

- PaymentIntents confirmed by Stripe.js (cards, wallets, 3D Secure) or charged to a saved payment method, with manual
  captures, cancellations and refunds
- Checkout Sessions for one-time payments and subscriptions, expired when their payment is canceled
- SetupIntents saving a payment method, and the default payment method of a customer
- Billing subscriptions, their invoices, the recurring prices read into the plans, and the customer portal
- the signed webhooks, verified with the signing secret of their endpoint

Every write carries the idempotency key of its record, and the errors of Stripe are thrown as the `PaymentError` of
the payments: `PAYMENT_DECLINED` for a refused card, `PAYMENT_REQUEST_INVALID` for a rejected request,
`PAYMENT_GATEWAY_UNAVAILABLE` for a rate limit, a broken connection or a server error.

## Installation

```sh
npm install @appweaver/payments @appweaver/stripe
```

or `weaver module add payments` in a project created with `@appweaver/create`.

## Configuration

A Stripe account is a gateway of the `payments.gateways` config whose driver is `stripe`, the default driver of a
gateway named `stripe`:

```json
{
  "config": {
    "payments": {
      "gateways": {
        "stripe": {
          "secretKey": "sk_live_...",
          "publicKey": "pk_live_...",
          "webhookSecret": "whsec_..."
        }
      }
    }
  }
}
```

or `PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY`, `PAYMENTS_GATEWAYS_STRIPE_PUBLIC_KEY` and
`PAYMENTS_GATEWAYS_STRIPE_WEBHOOK_SECRET`. Several accounts are several gateways, each with `"driver": "stripe"` and
the `countries` or `currencies` whose payments it takes. `apiVersion` pins the version of the Stripe API (the one of
the SDK by default) and `apiUrl` calls another host, i.e. `stripe-mock`.

In the Stripe dashboard, add a webhook endpoint at `https://<host>/payments/webhooks/<gateway>`
(`/payments/webhooks/stripe` above) with the `payment_intent.*`, `refund.*`, `charge.dispute.*`, `payment_method.*`,
`customer.subscription.*`, `invoice.*`, `checkout.session.*` and `customer.deleted` events, and set its signing secret
as the `webhookSecret` of the gateway. Locally, `stripe listen --forward-to localhost:5000/payments/webhooks/stripe`
prints the secret to use.

## Usage

The payments are taken with `PaymentsService` and `SubscriptionsService` of `@appweaver/payments`; the client confirms
a payment with Stripe.js, the `clientSecret` and the `publicKey` of its `nextAction`:

```ts
import { inject } from '@appweaver/core';
import { PaymentsService } from '@appweaver/payments';

const { payment, nextAction } = await inject(PaymentsService).createPayment({
  amount: 1999,
  currency: 'EUR',
  userId: user.id,
  email: user.email
});
// Client: stripe.confirmPayment({ elements, clientSecret: nextAction.clientSecret, ... })
```

The plans are the recurring prices of the account, their `lookup_key` the key of the plan
(`weaver run payments-sync-plans`). For a call the gateway does not wrap, its `client` is the client of the SDK:

```ts
import { StripeGateway } from '@appweaver/stripe';

const gateway = (await inject(PaymentsService).gateway(
  'stripe'
)) as StripeGateway;
const balance = await gateway.client.balance.retrieve();
```

## Documentation

- [Payments reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/payments.md) – the gateways, the payments, the subscriptions, the webhooks, the events and the emails in full
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
