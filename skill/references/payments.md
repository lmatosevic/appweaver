# Payments

`@appweaver/payments` takes online payments through payment gateways: one-time payments confirmed by the client or
charged to a saved payment method, hosted checkout pages, authorizations captured later, refunds, saved payment
methods, recurring payments (plans, subscriptions, invoices), the signed webhooks of the gateways, and the emails of
the payments. The `stripe` driver of `@appweaver/stripe` reaches Stripe with the official `stripe` SDK. Several
gateways are usable at once, i.e. one Stripe account per legal entity, selected by the country or the currency of a
payment.

```sh
weaver module add payments   # or: npm install @appweaver/payments @appweaver/stripe
weaver generate              # the models of the module join the Prisma schema
weaver migration new add_payments
```

`weaver module add payments` ends with these two steps as its `Next steps`.

The module requires `@appweaver/data`, uses the `Queue` (the `payments` queue, so install `@appweaver/bullmq` in
production: the jobs of the `memory` queue are lost on a restart, and delivered again a minute later by a maintenance
job) and, for its routes and webhooks, `@appweaver/web`. It works without a server, i.e. in a worker.

How the money moves safely:

- **No card data on the server.** The client confirms a payment with the library of the gateway (Stripe.js, the
  mobile SDKs) or on its hosted page. The application sees a payment method only as its brand, last four digits and
  expiry.
- **The amount is set by the server.** No route of the module takes an amount from a client: the application calls
  `createPayment` with the amount it computed from its own records, an order or a cart.
- **Integer minor units.** An amount is an integer of the minor units of its currency (`1999` for 19.99 USD, `500`
  for 500 JPY), stored in `BigInt` columns, never a float.
- **The gateway is the source of truth.** A record only moves with what its gateway reports: the answer of a call, a
  webhook, or the reconciliation. A redirect back to the application never marks a payment as paid.
- **Idempotent writes.** Every write to a gateway carries an idempotency key derived from its record, and a record is
  stored before its gateway is called, so a retried request or a crash never charges twice.

## Configuration

A gateway is an account at a payment provider, named by the application. Its name is stored with every record it
creates (`provider`) and ends the URL of its webhooks, so it is never renamed once it took a payment.

```jsonc
{
  "config": {
    "payments": {
      "gateways": {
        // A gateway named after its driver needs no `driver`
        "stripe": {
          "secretKey": "${STRIPE_SECRET_KEY}",
          "publicKey": "${STRIPE_PUBLIC_KEY}",
          "webhookSecret": "${STRIPE_WEBHOOK_SECRET}"
        }
      },
      "currency": "EUR",
      "successUrl": "https://shop.example.com/checkout/done",
      "cancelUrl": "https://shop.example.com/checkout",
      "routes": { "enabled": true }
    }
  },
  "environments": {
    "test": {
      "payments": { "defaultGateway": "fake" }
    }
  }
}
```

| Gateway property | Description                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------ |
| `driver`         | The driver reaching the provider, `stripe` or `fake`. Default: the name of the gateway                 |
| `secretKey`      | The secret API key of the account (`sk_live_...`), required by the `stripe` driver                     |
| `publicKey`      | The publishable key the client confirms a payment with (`pk_live_...`), returned with a `confirm`      |
| `webhookSecret`  | The signing secret of the webhook endpoint (`whsec_...`); without it every webhook is refused          |
| `countries`      | The countries whose payments the gateway takes, ISO 3166-1 alpha-2 codes                               |
| `currencies`     | The currencies the gateway takes when no country selects one, ISO 4217 codes                           |
| `apiVersion`     | The version of the provider API. Default: the one the driver is built for                              |
| `apiUrl`         | The base URL of the provider API, i.e. of a mock server                                                |
| `timeout`        | The timeout of a request. Default: `payments.timeout`                                                  |
| `maxRetries`     | The retries of a request failing on the network or with a server error. Default: `payments.maxRetries` |

Each property is also a variable, `PAYMENTS_GATEWAYS_<NAME>_<PROPERTY>` (`PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY`), a
gateway named in camelCase spelled in upper snake case (`stripeUs` is `PAYMENTS_GATEWAYS_STRIPE_US_SECRET_KEY`). Every
key of the module is listed in the [configuration](./configuration.md#payments-payments_). The startup fails with
`CONFIGURATION_INVALID` for a default gateway that is not configured, for several gateways without
`payments.defaultGateway`, and in production without any gateway. A gateway whose driver package is not installed, or
a Stripe gateway without its `secretKey`, fails the first call using it.

### Several gateways

Laws, acquirers and fees differ by country, so an application may take its payments through several accounts at
once. Each is a gateway of its own, with its own keys, webhook endpoint and customers:

```jsonc
"payments": {
  "defaultGateway": "stripeEu",
  "gateways": {
    "stripeEu": { "driver": "stripe", "secretKey": "${STRIPE_EU_SECRET_KEY}", "webhookSecret": "${STRIPE_EU_WEBHOOK_SECRET}", "publicKey": "pk_live_..." },
    "stripeUs": { "driver": "stripe", "secretKey": "${STRIPE_US_SECRET_KEY}", "webhookSecret": "${STRIPE_US_WEBHOOK_SECRET}", "publicKey": "pk_live_...", "countries": ["US", "CA"] },
    "stripeUk": { "driver": "stripe", "secretKey": "${STRIPE_UK_SECRET_KEY}", "webhookSecret": "${STRIPE_UK_WEBHOOK_SECRET}", "publicKey": "pk_live_...", "countries": ["GB"], "currencies": ["GBP"] }
  }
}
```

The gateway of a call is the first of:

1. The `gateway` it names: `createPayment({ gateway: 'stripeUs', ... })`.
2. The name returned by the resolver of the application, when one is set.
3. The first gateway whose `countries` hold the `country` of the call.
4. The first gateway whose `currencies` hold its currency.
5. `payments.defaultGateway`, otherwise the only configured gateway.

```ts
// src/payments/index.ts, an application file
import { setPaymentGatewayResolver } from '@appweaver/payments';

// Anything the config cannot express, i.e. the legal entity of the user. `undefined` leaves it to the config.
setPaymentGatewayResolver(({ country, currency, userId }) =>
  country && EU_COUNTRIES.includes(country) ? 'stripeEu' : undefined
);
```

A name that is not a configured gateway fails with `PAYMENT_GATEWAY_UNKNOWN`. A user is a separate customer at each
gateway (`PaymentCustomer` per `provider`), with their own saved payment methods there, and the plans are read per
gateway, the same `key` naming the same plan on each (`pro-monthly`). A record stays with the gateway that created it:
its refund, capture or cancellation always goes to its `provider`, whatever the selection rules are by then.

### Stripe

1. Install `@appweaver/stripe` and set the `secretKey` and the `publicKey` of the gateway from the Stripe dashboard
   (Developers > API keys). The test keys (`sk_test_...`) of a sandbox move no money.
2. Add a webhook endpoint (Developers > Webhooks) at `https://<host>/payments/webhooks/<gateway>`, the name of the
   gateway at its end (`/payments/webhooks/stripe`), and set its signing secret as `webhookSecret`. Each gateway has
   its own endpoint and secret. The events of connected accounts (Connect) are ignored.
3. Select the events of the endpoint:

| Events                                                                                                                      | Moves                         |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `payment_intent.succeeded`, `.payment_failed`, `.canceled`, `.processing`, `.requires_action`, `.amount_capturable_updated` | The payments and their ledger |
| `refund.created`, `refund.updated`, `refund.failed`                                                                         | The refunds                   |
| `charge.dispute.created`, `.updated`, `.closed`, `.funds_withdrawn`, `.funds_reinstated`                                    | The disputes (chargebacks)    |
| `payment_method.attached`, `.updated`, `.automatically_updated`, `.detached`                                                | The saved payment methods     |
| `customer.subscription.created`, `.updated`, `.deleted`, `.paused`, `.resumed`, `.trial_will_end`                           | The subscriptions             |
| `invoice.finalized`, `invoice.paid`, `invoice.payment_failed`, `invoice.voided`, `invoice.marked_uncollectible`             | The invoices and the renewals |
| `checkout.session.completed`, `.expired`, `.async_payment_succeeded`, `.async_payment_failed`                               | The hosted checkout pages     |
| `customer.deleted`                                                                                                          | A customer deleted at Stripe  |

Any other event is stored as `ignored` and answered with `200`. Locally, forward the events with the Stripe CLI and
use the secret it prints:

```sh
stripe listen --forward-to localhost:3000/payments/webhooks/stripe
```

The driver creates PaymentIntents with automatic payment methods, Checkout Sessions, SetupIntents, Billing
subscriptions and customer portal sessions. Its Checkout Sessions turn Adaptive Pricing off
(`adaptive_pricing: { enabled: false }`, whatever the dashboard setting): the customer pays in the currency of the
payment, the one of its record, its refunds and its ledger, as with the PaymentIntents of `createPayment`, which Stripe
never localizes, and a payment taken in another currency would be [held](#a-payment-the-client-confirms). To charge
local currencies, list them in `payments.currencies` and pass the `currency` of each payment.

The driver converts the ISO 4217 minor units of the module to the ones of Stripe for every amount it sends (payments,
captures, refunds, checkout prices) and reads (payments, refunds, disputes, invoices, prices, fees), where they differ:

| Currency     | ISO 4217 decimals | Stripe decimals | The driver                                                                    |
| ------------ | ----------------- | --------------- | ----------------------------------------------------------------------------- |
| `ISK`, `UGX` | 0                 | 2, always `00`  | Sends `amount * 100`, reads the amount divided by 100                         |
| `MGA`        | 2                 | 0               | Sends `amount / 100`, refusing a fractional one with `PAYMENT_AMOUNT_INVALID` |

These values come from the "zero-decimal currencies" and "special cases" of the Stripe documentation, which could not
be checked again online when they were written. `HUF` and `TWD` are two-decimal at Stripe like in ISO 4217 (whole
amounts only in their payouts). A capture or a refund of an amount without the `currency` of the payment reads it from
Stripe first. `(await payments.gateway('stripe') as StripeGateway).client` is the client
of the SDK, for a call the module does not wrap. The health check of a Stripe gateway reads the balance of its account.

## One-time payments

`PaymentsService` is defined with the database and a queue:

```ts
import { inject } from '@appweaver/core';
import { PaymentsService } from '@appweaver/payments';

const payments = inject(PaymentsService);
```

### A payment the client confirms

The server creates the payment, the client confirms it with the `clientSecret` and the `publicKey` of the next action
in the card form of the gateway, and the result arrives in a webhook:

```ts
// POST /api/orders/:id/pay, a route of the application
const { payment, nextAction } = await payments.createPayment({
  amount: order.total, // minor units, computed by the server
  currency: 'EUR',
  userId: user.id,
  email: user.email,
  description: `Order ${order.number}`,
  reference: String(order.id),
  referenceType: 'order',
  idempotencyKey: `order-${order.id}`, // the same order never creates a second payment
  country: order.billingCountry // selects the gateway
});
return { paymentId: payment.id, nextAction };
// nextAction: { type: 'confirm', clientSecret: 'pi_..._secret_...', publicKey: 'pk_live_...' }
```

```ts
// The browser, with Stripe.js: the card never reaches the application
const stripe = await loadStripe(nextAction.publicKey);
const elements = stripe.elements({ clientSecret: nextAction.clientSecret });
elements.create('payment').mount('#payment');
await stripe.confirmPayment({ elements, confirmParams: { return_url } });
```

```ts
// src/payments/index.ts: the order is paid when the gateway says so
import { onPaymentEvent } from '@appweaver/payments';

onPaymentEvent('payment.succeeded', async ({ payment }) => {
  if (payment?.referenceType === 'order') {
    await injectService('Order').update(Number(payment.reference), {
      status: 'Paid'
    });
  }
});
```

| `createPayment` input                | Description                                                                                                                                                                                                                                                                            |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `amount`                             | The amount in minor units, a positive safe integer (`toMinorUnits(19.99, 'USD')` converts a decimal)                                                                                                                                                                                   |
| `currency`                           | ISO 4217 code. Default: `payments.currency`                                                                                                                                                                                                                                            |
| `userId`, `email`, `name`, `locale`  | The user paying, whose customer of the gateway is created on their first payment with these details; a payment without a `userId` (a guest) has no customer and no saved methods, and its emails go to its `email`                                                                     |
| `gateway`, `country`                 | Select the gateway, see [several gateways](#several-gateways)                                                                                                                                                                                                                          |
| `paymentMethodId`                    | The ID of a saved `PaymentMethod` of the user, charged at once without the client                                                                                                                                                                                                      |
| `offSession`                         | Charge the saved method while the user is away, i.e. from a job                                                                                                                                                                                                                        |
| `savePaymentMethod`                  | Save the payment method of the payment for later ones                                                                                                                                                                                                                                  |
| `captureMethod`                      | `manual` only authorizes the amount, see [manual capture](#manual-capture). Default: `automatic`                                                                                                                                                                                       |
| `description`, `statementDescriptor` | What is paid for, and the text on the statement of the customer                                                                                                                                                                                                                        |
| `reference`, `referenceType`         | What the payment is for in the application, found again with `findPayments(reference, type)`                                                                                                                                                                                           |
| `idempotencyKey`                     | A key of the caller: a second call with it returns the payment of the first one, or sends it again when the gateway never answered (within 23 hours, never charged twice), a call of another amount, currency or user fails with `PAYMENT_REQUEST_INVALID` (`param: 'idempotencyKey'`) |
| `returnUrl`                          | Where the gateway sends the customer back after a redirect of their bank. Default: the return route                                                                                                                                                                                    |
| `metadata`                           | String values stored with the record and sent to the gateway                                                                                                                                                                                                                           |

The `nextAction` of a result tells the client what to do:

| `type`     | The client                                                                                |
| ---------- | ----------------------------------------------------------------------------------------- |
| `none`     | Nothing: the payment is paid, authorized, processing or canceled, see its `status`        |
| `confirm`  | Confirms the `clientSecret` with the library of the gateway, created with the `publicKey` |
| `redirect` | Opens the `url`, a page of the gateway or of the bank of the customer                     |

A payment moves through `pending`, `requiresAction` (the bank wants a confirmation, i.e. 3D Secure), `processing`,
`authorized`, `succeeded`, `failed` and `canceled`. Only `succeeded` and `canceled` are final: a failed attempt may be
confirmed again with another card, on the same payment. `isFinalStatus(status)` and `canTransition(from, to)` tell.

A payment the gateway authorizes or takes in another currency, for another amount, or with more captured than its
`amount` is never marked paid: it waits in `processing` (or stays `authorized` on its capture) with the `failureCode`
`amount_mismatch` (`AMOUNT_MISMATCH`) and the amounts in its `failureMessage`, and a `payment.amountMismatch` event tells
of it once. A capture of a part of the amount is no mismatch. An admin settles a held payment with the service:

```ts
await payments.refundPayment(payment.id, { amount: 200 }); // gives back a part of what the gateway took, still held
await payments.acceptPayment(payment.id); // keeps it at what the gateway took, or
await payments.cancelPayment(payment.id); // gives back what is left of it, or releases its authorization
```

- `refundPayment` refunds from what the gateway took (its captured amount, in its currency), i.e. the excess before
  accepting it, and the payment stays held. The refund route of the admins does the same.
- `acceptPayment` gives the payment the `amount` and `currency` the gateway reports, clears its `failureCode` and moves
  it on to the state of the gateway with its usual event (`payment.succeeded`, or `payment.authorized` to capture it).
  It is then like any other payment, the refunds made while it was held in its ledger. A payment that is not held
  fails with `PAYMENT_INVALID_STATE`.
- `cancelPayment` of a held payment whose money the gateway took refunds what is left of it (nothing when it was
  refunded on the dashboard) and cancels it (`payment.canceled`), keeping its `failureCode`. One the gateway only
  authorized has its authorization released, as any other.

A held payment keeps its amounts and reason while the gateway reports it again, and its `amountRefunded` counts only
refunds in its own currency (the ledger entries carry theirs).

### Charging a saved payment method

```ts
const { payment, nextAction } = await payments.createPayment({
  amount: 4900,
  userId: user.id,
  paymentMethodId: method.id,
  offSession: true // the user is not there to confirm
});
```

The payment is `succeeded` at once, or the call throws `PAYMENT_DECLINED` with the `declineCode` of the bank in its
details, the payment recorded as `failed`. A bank wanting a confirmation leaves it `requiresAction` with a `confirm`
or `redirect` next action for the client.

### Hosted checkout

`createCheckout` creates a page of the gateway where the customer pays, without any payment form in the application:

```ts
const { payment, nextAction } = await payments.createCheckout({
  amount: order.total,
  currency: 'EUR',
  userId: user.id,
  email: user.email,
  description: `Order ${order.number}`,
  reference: String(order.id)
});
// nextAction: { type: 'redirect', url: 'https://checkout.stripe.com/...' }, the client opens the url
```

The customer comes back to the return route of the module (`GET /payments/return/<id>`), which reads the payment from
its gateway, since they may be back before the webhook, and redirects to `payments.successUrl`, or to
`payments.cancelUrl` for a payment left unpaid, with `?paymentId=<id>&status=<status>`. The page there shows the
status and never fulfills an order: `payment.succeeded` does. `successUrl` and `cancelUrl` of the input replace the
return route. An expired page cancels its payment.

`cancelPayment` of a payment whose page is still open closes the page at the gateway first (`expireCheckout` of the
driver), so it cannot be paid afterwards. A page paid in the meantime is applied instead, and the call fails with
`PAYMENT_INVALID_STATE`: `payment.succeeded` then decides what happens with the money, i.e. a refund for an order
cancelled meanwhile. The `samples/webshop-api` application of the repository pays its orders this way
(`src/features/payments/order-payments.ts`).

### Manual capture

```ts
const { payment } = await payments.createPayment({
  amount: 12000,
  userId: user.id,
  paymentMethodId: method.id,
  captureMethod: 'manual'
}); // payment.status: 'authorized', announced as payment.authorized

await payments.capturePayment(payment.id); // all of it, or
await payments.capturePayment(payment.id, 9000); // a part, the rest released
await payments.cancelPayment(payment.id); // or release the authorization
```

A gateway without the capability fails with `PAYMENT_CAPABILITY_UNSUPPORTED`, a payment that is not `authorized` with
`PAYMENT_INVALID_STATE`, an amount above the authorized one with `PAYMENT_AMOUNT_INVALID`.

### Refunds

```ts
await payments.refundPayment(payment.id); // what is left of it
const refund = await payments.refundPayment(payment.id, {
  amount: 500,
  reason: 'Damaged item',
  idempotencyKey: `return-${itemId}`
});
```

It returns the `PaymentTransaction` of the refund and raises the `amountRefunded` of the payment, whose status stays
`succeeded`. A refund above what is left fails with `PAYMENT_REFUND_EXCEEDED` (`details.refundable`), one of a payment
that is not paid with `PAYMENT_INVALID_STATE`, except one held for an [amount mismatch](#a-payment-the-client-confirms). A refund the gateway still processes (`pending`) counts as made: what is
left excludes it. A refund made in the dashboard of the gateway arrives by webhook and is recorded the same way.

### Reading payments

| Method                                    | Returns                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| `getPayment(id)`                          | The payment, `PAYMENT_NOT_FOUND` for an unknown one                                         |
| `findPayments(reference, type?)`          | The payments of what the application sells, the newest first                                |
| `listTransactions(id)`                    | The ledger of a payment: its authorization, charge, capture, refunds and disputes           |
| `syncPayment(id)`                         | Reads the payment from its gateway and applies its state, returning it with its next action |
| `cancelPayment(id)`                       | Cancels a payment that is not paid, closing its hosted checkout page                        |
| `acceptPayment(id)`                       | Accepts a payment held for an amount mismatch at the amount and currency its gateway took   |
| `gateways()` / `selectGateway(selection)` | The names of the gateways, and the one a selection resolves to                              |
| `gateway(name?)` / `publicKey(name?)`     | The driver of a gateway, and its public key                                                 |

## Saved payment methods

```ts
// The server starts a setup, the client confirms it like a payment
const nextAction = await payments.createSetup({
  userId: user.id,
  email: user.email
});
// The browser: stripe.confirmSetup({ elements, confirmParams: { return_url } })

const methods = await payments.listPaymentMethods(user.id); // the default one first
await payments.setDefaultPaymentMethod(methods[1].id); // charged by the subscriptions
await payments.detachPaymentMethod(methods[0].id); // removed at the gateway too
```

The saved method arrives with a webhook of the gateway (`paymentMethod.attached`), the first one of a customer
becoming their default. `savePaymentMethod: true` of a payment saves the method it is paid with.
`ensureCustomer({ userId, email, name, locale })` returns the `PaymentCustomer` of a user at a gateway, created there
on the first call, a changed email, name or locale sent to the gateway; `findCustomer(userId, gateway?)` only reads it.

## Subscriptions

The gateway owns the billing cycle: it renews a subscription, retries a failed renewal and sends the webhooks moving
the records. The application creates the prices at the gateway, reads them into plans, and subscribes its users.

### Plans

A plan is a recurring price of a gateway. Create the prices in the Stripe dashboard (or with the API), give each a
**lookup key** (`pro-monthly`), which becomes the `key` of its plan, the same on every gateway. A price without one is
keyed by its ID. Then read them:

```sh
weaver run payments-sync-plans          # every gateway
weaver run payments-sync-plans stripe   # one gateway
```

`SubscriptionsService.syncPlans(gateway?)` does the same, i.e. at startup or from a scheduled job. A price that is
archived or gone makes its plan inactive. `listPlans(gateway?)` returns the active plans, the cheapest first.

### Subscribing

```ts
import { SubscriptionsService } from '@appweaver/payments';

const subscriptions = inject(SubscriptionsService);

// With a saved payment method, the default one of the customer or `paymentMethodId`
const { subscription, nextAction } = await subscriptions.subscribe({
  userId: user.id,
  email: user.email,
  plan: 'pro-monthly',
  quantity: 3, // i.e. seats
  trialDays: 14, // default: the trial of the price
  idempotencyKey: formId // the same form never subscribes twice
});

// Or on the page of the gateway, where the customer enters their card
const { nextAction } = await subscriptions.createCheckout({
  userId: user.id,
  email: user.email,
  plan: 'pro-monthly'
}); // { type: 'redirect', url }
```

A `PAYMENT_GATEWAY_UNAVAILABLE` leaves the subscription `incomplete`, since the gateway may have started it without its
answer arriving: its webhook then activates it. Call again with the same `idempotencyKey`, or two subscriptions may
start; without a key, check `isActive` first. Any other error ends it.

A second call with an `idempotencyKey`, of `subscribe` or `createCheckout`, returns the subscription of the first one (or
its page while it is open), also a refused one (`canceled`), so use a new key for another attempt. It is sent to the
gateway again only when the gateway never answered, for 23 hours, and fails with `PAYMENT_INVALID_STATE` later. The key
of another user, plan, quantity or method fails with `PAYMENT_REQUEST_INVALID` (`param: 'idempotencyKey'`). The routes
take a key of the client in their body, separate for each user.

A subscription is `incomplete` until its first payment is made: `subscribe` returns a `confirm` next action when the
bank wants it confirmed or the customer has no saved method, and the subscription starts with the webhook of the paid
invoice (`subscription.created`). An unknown plan fails with `PAYMENT_PLAN_UNKNOWN`.

| Status       | Means                                                                   |
| ------------ | ----------------------------------------------------------------------- |
| `incomplete` | Created, its first payment not made yet                                 |
| `trialing`   | In its trial, nothing charged yet                                       |
| `active`     | Paid                                                                    |
| `pastDue`    | A renewal failed, the gateway retries it (`pastDueAt` holds since when) |
| `unpaid`     | The retries are exhausted, the gateway keeps it without access          |
| `paused`     | Paused at the gateway                                                   |
| `canceled`   | Ended                                                                   |

### Access

```ts
if (await subscriptions.isActive(user.id, 'pro-monthly')) {
  // trialing or active, or pastDue for less than payments.subscriptions.gracePeriod
}
const subscription = await subscriptions.findSubscription(user.id); // the newest started and not canceled, or null
```

### Changing and canceling

```ts
await subscriptions.changePlan(subscription.id, 'pro-yearly', { quantity: 5 }); // prorated by default
await subscriptions.cancel(subscription.id); // at the end of the paid period (cancelAtPeriodEnd)
await subscriptions.resume(subscription.id); // keep it after all
await subscriptions.cancel(subscription.id, false); // end it at once
const invoices = await subscriptions.listInvoices(subscription.id);
const url = await subscriptions.createPortalSession(
  { userId: user.id },
  returnUrl
);
```

`createPortalSession` returns the URL of the page of the gateway (the Stripe customer portal) where the user manages
their payment methods, subscriptions and invoices themselves; what they change there arrives by webhook. A renewal is
a `Payment` of its own, linked to the subscription (`subscriptionId`) and its `PaymentInvoice`, announced as
`payment.succeeded` and `invoice.paid`. A canceled subscription fails a change with `PAYMENT_INVALID_STATE`.

### One-time payments only

The subscriptions are on by default. An application taking one-time payments only, i.e. a webshop, turns them off and
gets three tables less:

```jsonc
{ "config": { "payments": { "subscriptions": { "enabled": false } } } }
```

With `payments.subscriptions.enabled: false`:

- The `PaymentPlan`, `PaymentSubscription` and `PaymentInvoice` models are not loaded, so `weaver generate` writes no
  table of theirs, and `Payment` and `PaymentCustomer` have no relation to them (`Payment` has no `subscriptionId`).
  The other six models, the one-time payments, the saved payment methods, the refunds, the webhooks and the emails
  work as before.
- Every method of the `SubscriptionsService` fails with `PAYMENT_SUBSCRIPTIONS_DISABLED`, but `createPortalSession`.
  The `payments-sync-plans` task fails the same way.
- The `/payment-subscriptions/*`, `/payment-invoices/*` and `/payment-plans/*` routes are not registered, and the
  generated client has no `subscribe`, `subscribeCheckout`, `cancelSubscription`, `resumeSubscription` or
  `changePlan` on `client.payments`.
- The webhook events of the subscriptions and invoices are stored as `ignored`, no `subscription.*` or `invoice.*`
  event is announced, and `paymentsReconcile` reads the payments only. A payment of a subscription started at the
  gateway itself, for a known customer, is still recorded, as any other payment.

Set it before the first `weaver generate`. Changing it later changes the database: run `weaver generate` and
`weaver migration new <name>` again. Turning the subscriptions off drops the three tables **with their data**, and the
subscriptions running at the gateway keep charging the customers there, so cancel them first.

## Events

`onPaymentEvent(type | type[] | '*', handler)` listens to what happens to the payments, whatever caused it: a call of
the application, a webhook, the dashboard of the gateway, the reconciliation. Register the handlers in an application
file or the `main` of a module. It returns a function removing the handler.

| Event                                               | When                                                                                           | Records of the event                                    |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `payment.succeeded`                                 | A payment is paid, a renewal included                                                          | `payment`, `paymentMethod`, `subscription` of a renewal |
| `payment.failed`                                    | An attempt of a payment was refused                                                            | `payment` (`failureCode`, `failureMessage`)             |
| `payment.requiresAction`                            | The bank holds a payment until the customer confirms it                                        | `payment`                                               |
| `payment.authorized`                                | A payment with the `manual` capture is authorized                                              | `payment`                                               |
| `payment.canceled`                                  | A payment was canceled, expired on its checkout page, or left unpaid for `payments.pendingTtl` | `payment`                                               |
| `payment.amountMismatch`                            | The gateway took another amount or currency than the payment's, which is held unpaid           | `payment` (`failureMessage`)                            |
| `refund.succeeded` / `refund.failed`                | A refund was made, or failed at the bank                                                       | `payment`, `transaction`                                |
| `dispute.opened` / `dispute.closed`                 | A chargeback was opened, then won or lost (`transaction.status`)                               | `payment`, `transaction`                                |
| `paymentMethod.attached` / `paymentMethod.detached` | A payment method was saved or removed                                                          | `paymentMethod`                                         |
| `subscription.created`                              | A subscription started: its trial began or its first payment was made                          | `subscription`                                          |
| `subscription.updated`                              | Its plan, quantity, period or `cancelAtPeriodEnd` changed                                      | `subscription`                                          |
| `subscription.pastDue`                              | A renewal failed                                                                               | `subscription`                                          |
| `subscription.canceled`                             | It ended                                                                                       | `subscription`                                          |
| `subscription.trialWillEnd`                         | Its trial ends in a few days                                                                   | `subscription`                                          |
| `invoice.paid` / `invoice.paymentFailed`            | An invoice of a subscription was paid, or an attempt to collect it failed                      | `invoice`, `subscription`, `payment`                    |

A handler receives `{ id, type, gateway, userId, createdAt }` with the records the event is about, as they are when it
is delivered, and the `customer` of the gateway when known.

- An event is written in the transaction of the change it tells of, then delivered by a job of the `payments` queue:
  it is never lost with a crash, and never announced for a change that was rolled back.
- Delivery is **at least once**. The `id` of an event is the same on every delivery, so a handler doing something that
  must happen once (shipping, crediting) makes it idempotent, i.e. by a status of its own record or by storing the id.
  An event is never delivered by two jobs at the same time: the one running its handlers holds it, however long they
  take, and the event of a process that stopped is delivered again a minute later.
- A handler that throws has the event delivered again to every handler, up to `payments.eventMaxAttempts` times with
  an exponential backoff, then marked as `failed` (`PaymentEvent.status`, `lastError`).
- The handlers run outside of any request, so without a user and without the policies.

## Emails

With a mailer (`@appweaver/nodemailer`), the module emails the customer of a payment, at the `email` and in the
`locale` of their `PaymentCustomer`. A payment of a guest, created with an `email` and no `userId`, has its emails sent
to that address, in the default locale:

| Email                 | Event                                                   | Template                           | Translations (`emails.payments.*`) | Switch (`payments.emails.*`) |
| --------------------- | ------------------------------------------------------- | ---------------------------------- | ---------------------------------- | ---------------------------- |
| Receipt               | `payment.succeeded`                                     | `emails/payment-receipt`           | `receipt`                          | `receipt`                    |
| Failed payment        | `payment.failed`                                        | `emails/payment-failed`            | `failed`                           | `failed`                     |
| Refund                | `refund.succeeded`                                      | `emails/payment-refunded`          | `refunded`                         | `refunded`                   |
| Confirmation needed   | `payment.requiresAction` of a subscription payment only | `emails/payment-action-required`   | `actionRequired`                   | `actionRequired`             |
| Canceled subscription | `subscription.canceled`                                 | `emails/subscription-canceled`     | `subscriptionCanceled`             | `subscriptionCanceled`       |
| Trial ending          | `subscription.trialWillEnd`                             | `emails/subscription-trial-ending` | `trialEnding`                      | `trialEnding`                |

The module ships the `.html` and `.subject` templates of each email, with the `layouts/email.html` layout and the
`partials/email-button.html` partial they share, and their English translations. All of it is replaced piece by piece
by the application:

- **A template**: a file of the same name in `templates/` of the application (`templates/emails/payment-receipt.html.hbs`,
  or the layout to restyle every email) replaces the one of the module. A locale variant
  (`payment-receipt.de.html.hbs`) works as for any template, see [templates](./templates.md).
- **A text**: the keys of `locales/<locale>.json` replace the ones of the module, and add the other languages:

```json
{
  "emails": {
    "payments": {
      "labels": {
        "description": "Beschreibung",
        "plan": "Tarif",
        "reference": "Referenz",
        "method": "Zahlungsmethode",
        "date": "Datum",
        "receipt": "Beleg",
        "reason": "Grund",
        "retry": "Nächster Versuch",
        "link": "Zahlung bestätigen"
      },
      "receipt": {
        "subject": "Ihr Beleg über {amount}",
        "message": "Vielen Dank, wir haben Ihre Zahlung über {amount} erhalten.",
        "receipt": "Beleg ansehen"
      }
    }
  }
}
```

The other keys are `failed`, `refunded`, `trialEnding` (`subject`, `message`, `hint`), `actionRequired` (`subject`,
`message`, `action`, `hint`) and `subscriptionCanceled` (`subject`, `message`).

The templates and the translations receive, already formatted for the locale: `amount` (`€19.99`), `description`,
`reference`, `plan` (the name of the plan), `method` (`visa •••• 4242`), `reason` (why a payment failed), `receipt`
(the URL of the receipt of the gateway), `link` (where the customer confirms a payment: the hosted invoice, otherwise
`payments.successUrl`), `date`, `retry` (the next attempt of a failed renewal) and `appName`.

Without `@appweaver/handlebars` an email is sent as the plain text of its translations. Nothing is sent without a
mailer, without an address of the customer or of the payment, or with `payments.emails.enabled: false`. An email is sent once its event
is delivered to the handlers, and a failing one is logged, never a reason to run the handlers again. To send the
emails yourself, turn them off and call the mailer from `onPaymentEvent`; `sendPaymentEmail(event)` sends the email of
an event on demand.

## Routes

The webhook and return routes are always registered with `@appweaver/web`, at the root of the server, outside of the
API prefix and the OpenAPI document:

| Route                              | Purpose                                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `POST /payments/webhooks/:gateway` | The webhook endpoint of a gateway: verifies the signature over the raw body, stores the event, answers `200` |
| `GET /payments/return/:id`         | Where a hosted page sends the customer back, redirecting to `payments.successUrl` or `cancelUrl`             |

`payments.routes.enabled: true` adds the routes of the API (`/api` by default), for an authenticated user:

| Route                                                                                  | Purpose                                                                                                                                                                     |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /payments/:id`, `POST /payments/query`                                            | The payments of the user                                                                                                                                                    |
| `GET /payment-methods/:id`, `POST /payment-methods/query`                              | Their saved payment methods                                                                                                                                                 |
| `GET /payment-transactions/:id`, `POST /payment-transactions/query`                    | Their ledger entries: charges, refunds, disputes                                                                                                                            |
| `GET /payment-subscriptions/:id`, `POST /payment-subscriptions/query`                  | Their subscriptions                                                                                                                                                         |
| `GET /payment-invoices/:id`, `POST /payment-invoices/query`                            | Their invoices                                                                                                                                                              |
| `GET /payment-plans/:id`, `POST /payment-plans/query`                                  | The active plans                                                                                                                                                            |
| `POST /payment-methods/setup`                                                          | Starts saving a payment method, answering `{ nextAction }`                                                                                                                  |
| `POST /payment-methods/:id/default`, `DELETE /payment-methods/:id`                     | Sets the default payment method, removes one                                                                                                                                |
| `POST /payment-subscriptions/subscribe`                                                | Subscribes to `{ plan, quantity?, paymentMethodId?, idempotencyKey? }`, answering `{ subscription, nextAction }`                                                            |
| `POST /payment-subscriptions/checkout`                                                 | Subscribes on the page of the gateway, answering the `redirect` next action                                                                                                 |
| `POST /payment-subscriptions/:id/cancel`, `/:id/resume`, `/:id/plan`                   | Cancels (`{ atPeriodEnd? }`), keeps, or moves a subscription to `{ plan, quantity? }`                                                                                       |
| `POST /payments/portal`                                                                | Answers the `url` of the billing page of the gateway (`{ returnUrl? }`)                                                                                                     |
| `POST /payments/:id/refund`, `/:id/capture`, `/:id/cancel`, `/:id/accept`, `/:id/sync` | The admin roles only (`payments.routes.adminRoles`): refund `{ amount?, reason? }`, capture `{ amount? }`, cancel, accept a payment held for an amount mismatch, read again |

- The routes of the subscriptions, the invoices and the plans are registered with `payments.subscriptions.enabled`
  only, see [one-time payments only](#one-time-payments-only).
- The record routes are read-only, and their policies show a user their own records (`userId`), the admin roles the
  records of everyone. A record of another user answers `404`. `isPaymentAdmin(user)` tells the admin roles.
- A model of the module the application defines its own routes for (`createRoutes({ modelName: 'Payment', ... })`)
  keeps those, and the module adds none for it.
- The bodies of the user routes take `gateway` and `country` to select the gateway.
- There is no route creating a one-time payment, on purpose: the amount comes from the application. Add your own
  route calling `createPayment` or `createCheckout`, as in [a payment the client confirms](#a-payment-the-client-confirms).
- The generated client calls the routes with `client.payments` (`subscribe`, `setupPaymentMethod`, `portal`,
  `refund`, ...) and reads the records with their resource clients, see
  [client.md](./client.md#paymentsclient). The bodies and the answers are the `Payments<Name>` models of the OpenAPI
  document (`PaymentsSubscribeRequest`, `PaymentsNextAction`).

## Data models

The module brings its models to the Prisma schema with `weaver generate`. Their names are taken, so an application
with its own `Payment` model renames it first.

| Model                 | Holds                                                                                                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PaymentCustomer`     | The customer of a user at a gateway: `provider`, `providerCustomerId`, `userId`, `email`, `name`, `locale`                                                                                                             |
| `PaymentMethod`       | A saved payment method: `type`, `brand`, `last4`, `expMonth`, `expYear`, `country`, `isDefault`                                                                                                                        |
| `Payment`             | A payment: `status`, `amount`, `currency`, `amountCaptured`, `amountRefunded`, `captureMethod`, `disputed`, `email`, `reference`, `referenceType`, `failureCode`, `failureMessage`, `receiptUrl`, `metadata`, `paidAt` |
| `PaymentTransaction`  | An entry of the ledger of a payment, append-only: `type` (`authorization`, `capture`, `charge`, `refund`, `dispute`), `status`, `amount`, `fee`, `reason`, `occurredAt`                                                |
| `PaymentPlan`         | A recurring price: `key`, `name`, `amount`, `currency`, `interval`, `intervalCount`, `trialDays`, `active`                                                                                                             |
| `PaymentSubscription` | A subscription: `status`, `planKey`, `quantity`, `cancelAtPeriodEnd`, `currentPeriodStart`, `currentPeriodEnd`, `trialEnd`, `canceledAt`, `endedAt`, `pastDueAt`                                                       |
| `PaymentInvoice`      | An invoice of a subscription: `status`, `number`, `amountDue`, `amountPaid`, `attemptCount`, `nextAttemptAt`, `hostedUrl`, `pdfUrl`, `paidAt`                                                                          |
| `PaymentEvent`        | The outbox of the events of `onPaymentEvent`: `type`, `status` (`pending`, `delivered`, `failed`), `attempts`, `lastError`                                                                                             |
| `PaymentWebhookEvent` | The inbox of the webhooks: `providerEventId`, `type`, `status` (`received`, `processed`, `failed`, `ignored`), `attempts`, `lastError`, `payload`                                                                      |

- `PaymentPlan`, `PaymentSubscription` and `PaymentInvoice` exist with `payments.subscriptions.enabled` only, see
  [one-time payments only](#one-time-payments-only).
- Every record carries the `provider` (the name of its gateway) and the ID of its object there
  (`providerPaymentId`, `providerSubscriptionId`, ...), unique together.
- Every amount (`amount`, `amountCaptured`, `amountRefunded`, `fee`, `amountDue`, `amountPaid`) is a `bigInt` column of
  minor units, read by the services as a number. `toMinorUnits(19.99, 'USD')`, `fromMinorUnits(1999, 'USD')`,
  `formatAmount(1999, 'EUR', 'de')` and `currencyExponent('JPY')` convert and format them, with the minor units of
  ISO 4217 (`2` for HUF, IDR or COP, which `Intl` displays without decimals).
- `userId` is text without a relation to the user model, so deleting a user never deletes or blocks the financial
  records, which outlive them.
- The records are written by the module only. Read them with `injectService('Payment')` like any resource, i.e. to
  join them to the orders of the application, and extend their policies like any other.
- `metadata` is sent to the gateway with the record, so it holds no secret and no personal data beyond what the
  gateway already has. The module adds `appweaverPaymentId` and `appweaverSubscriptionId`, linking the objects of the
  gateway to their records.

## Webhooks

A webhook request is verified against the `webhookSecret` of its gateway over the bytes it was received with (a
signature older than `payments.webhooks.tolerance` is refused, against a replay), stored once by the ID of its event,
and answered with `200` at once. A job of the `payments` queue then applies it:

- **Once**: an event the gateway sends again is recognized by its ID and not processed twice.
- **In order**: the object of an event is read from the gateway again before it is applied
  (`payments.webhooks.refetch`), and a state only moves forward, so the events delivered late or out of order cannot
  move a record back.
- **Atomically**: the records and the events of `onPaymentEvent` are written in one transaction with the webhook
  marked as processed.
- **Retried**: a failing event is tried `payments.webhooks.maxAttempts` times, then kept as `failed` with its
  `lastError`, to be processed again once its cause is fixed:

```sh
weaver run payments-replay        # every failed webhook event
weaver run payments-replay <id>   # one stored event, by the ID of its PaymentWebhookEvent
```

A request with a missing or wrong signature answers `400` (`PAYMENT_WEBHOOK_INVALID`), and one for a gateway that is
not configured answers `404`. Keep the endpoint reachable without authentication: the signature is its authentication.

## Maintenance jobs

Registered as [maintenance jobs](./modules.md#maintenance-jobs), each run by one instance at a time:

| Job                      | Schedule | Does                                                                                                                                                                                                                                   |
| ------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `paymentsReconcile`      | `5m`     | Reads the payments and subscriptions in a state that is not final for longer than `payments.reconcileAfter` from their gateways again, catching the webhooks never received, and cancels the payments unpaid for `payments.pendingTtl` |
| `paymentsRedeliver`      | `1m`     | Queues the received webhook events and the pending events no job finished, i.e. after a crash                                                                                                                                          |
| `paymentEventsRetention` | `1h`     | Deletes the processed webhook events (`payments.webhooks.retention`) and the delivered events (`payments.eventRetention`); the failed ones are kept                                                                                    |

`weaver run maintenance paymentsReconcile` runs one by hand.

## The fake gateway

The built-in `fake` gateway calls no provider and moves no money. It is the default gateway while none is configured,
never available in production, and a project scaffolded with the `payments` module keeps it in the `test`
environment (`payments.defaultGateway: 'fake'`).
It has every capability and emits the events a provider would send to the webhook endpoint, processed the same way.

- **In development**: a hosted checkout opens a page of the application (`/payments/fake/checkout/...`) with a Pay and
  a Cancel link. Payments charged to a saved method are paid at once.
- **In tests**: drive it as the customer and the provider would:

```ts
import { inject } from '@appweaver/core';
import { FakePaymentGateway, PaymentsService } from '@appweaver/payments';

const payments = inject(PaymentsService);
const gateway = (await payments.gateway('fake')) as FakePaymentGateway;

const { payment } = await payments.createPayment({ amount: 1999, userId: 1 });
await gateway.confirmPayment(payment.providerPaymentId!); // or 'failed', 'requiresAction'
expect((await payments.getPayment(payment.id)).status).toBe('succeeded');
```

| Helper                                                 | Stands for                                                                       |
| ------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `confirmPayment(id, outcome?)`                         | The customer confirming a payment: `succeeded`, `failed`, `requiresAction`       |
| `attachPaymentMethod(customerId, card?)`               | A saved card, a Visa ending with 4242 by default                                 |
| `confirmSetup(setupId)`                                | The customer completing a setup                                                  |
| `completeCheckout(checkoutId, outcome?)`               | The customer paying on the hosted page, or the page expiring (`expired`)         |
| `addPrice(price?)`                                     | A recurring price, read by `syncPlans`                                           |
| `renewSubscription(id, outcome?)`                      | The renewal of a subscription, paid or `failed`                                  |
| `announceTrialEnd(id)`, `disputePayment(id, outcome?)` | The trial reminder, and a chargeback                                             |
| `signWebhook(event)`                                   | The body and the headers of a signed webhook request, for a test of the endpoint |
| `events`, `flush()`                                    | The events emitted so far, and waiting for their delivery                        |

`FAKE_DECLINED_METHOD` is a saved payment method always refused, `FAKE_ACTION_METHOD` one whose payments wait for the
customer. The events of the payments are delivered by the queue, so a test awaits its jobs before asserting on a
handler or an email. `registerPaymentGateway(name, DriverClass)` registers a driver class of a test under a driver
name, without a module.

## Errors

A `PaymentError` of `@appweaver/common`, mapped to the status below by the web module ([errors](./errors.md)):

| Code                             | Status | Thrown when                                                                            | Details                                                         |
| -------------------------------- | ------ | -------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `PAYMENT_DECLINED`               | 402    | The bank refused the payment method                                                    | `gateway`, `operation`, `declineCode`, `status`, `providerCode` |
| `PAYMENT_REQUEST_INVALID`        | 400    | The provider rejected the request, or an idempotency key of another payment            | `gateway`, `operation`, `param`, `status`, `providerCode`       |
| `PAYMENT_GATEWAY_UNAVAILABLE`    | 503    | The provider is unreachable, rate limiting or failing; a retry may succeed             | `gateway`, `operation`, `status`, `providerCode`                |
| `PAYMENT_GATEWAY_FAILED`         | 502    | Any other failure of the provider, i.e. wrong credentials                              | `gateway`, `operation`, `status`, `providerCode`                |
| `PAYMENT_GATEWAY_UNKNOWN`        | 500    | A gateway that is not configured                                                       | `gateway`                                                       |
| `PAYMENT_CAPABILITY_UNSUPPORTED` | 501    | The driver of the gateway cannot do what is asked                                      | `gateway`, `capability`                                         |
| `PAYMENT_AMOUNT_INVALID`         | 400    | An amount that is not a positive integer of minor units, or above what can be captured | `amount`, `currency`                                            |
| `PAYMENT_CURRENCY_UNSUPPORTED`   | 400    | A currency that is no ISO 4217 code, or not in `payments.currencies`                   | `currency`                                                      |
| `PAYMENT_NOT_FOUND`              | 404    | An unknown payment, or webhook event to replay                                         | `id`                                                            |
| `PAYMENT_INVALID_STATE`          | 409    | The payment or the subscription is in no state for the action                          | `id`, `status`, `action`                                        |
| `PAYMENT_REFUND_EXCEEDED`        | 409    | A refund above what is left of the payment                                             | `id`, `amount`, `refundable`                                    |
| `PAYMENT_METHOD_NOT_FOUND`       | 404    | An unknown payment method, or one of another customer                                  | `id`                                                            |
| `PAYMENT_PLAN_UNKNOWN`           | 404    | No active plan of the key at the gateway                                               | `plan`                                                          |
| `PAYMENT_SUBSCRIPTION_NOT_FOUND` | 404    | An unknown subscription                                                                | `id`                                                            |
| `PAYMENT_SUBSCRIPTIONS_DISABLED` | 501    | A call of the `SubscriptionsService` with `payments.subscriptions.enabled` off         |                                                                 |
| `PAYMENT_WEBHOOK_INVALID`        | 400    | A webhook with a missing, wrong or expired signature                                   | `gateway`, `reason`                                             |

```ts
import { ErrorCode, isAppweaverError } from '@appweaver/common';

try {
  await payments.createPayment({
    amount,
    userId,
    paymentMethodId,
    offSession: true
  });
} catch (e) {
  if (isAppweaverError(e) && e.is(ErrorCode.PaymentDeclined)) {
    // e.details.declineCode: 'insufficient_funds', 'expired_card', ...
  }
  throw e;
}
```

The message of a decline is the one of the provider, written for the customer. The original error of the SDK is the
`cause`.

## Operations

- **Health**: `payments.healthCheckGateways: ['stripe']` adds the gateways to the `payments` health check, each
  checked with a request using its credentials.
- **Telemetry**: a span per gateway call and the counters of the webhooks and the events, see
  [telemetry](./telemetry.md) (`telemetry.instrumentations.payments`).
- **Logs**: the `payments` logger. A webhook event that failed for good is logged as an error with the ID of its
  event, and a payment that could not be reconciled or was held for an amount mismatch as a warning.
- **Audit**: the webhook and return routes are not recorded in the audit log.
- **Going live**: set the live keys and the webhook secret of every gateway, install a persistent queue
  (`@appweaver/bullmq`), keep `payments.webhooks.refetch` on, and watch `PaymentWebhookEvent` and `PaymentEvent` for
  the `failed` status.

## A driver of another provider

A driver extends `PaymentGateway` of `@appweaver/payments`, created once per gateway with its `GatewayConfig`. It
implements the customers, `createPayment`, `getPayment`, `cancelPayment`, `refundPayment`, `verifyWebhook` and
`checkHealth`, declares its `capabilities` (`checkout`, `manualCapture`, `savedMethods`, `subscriptions`, `portal`,
`prices`) and overrides the methods of the ones it has (`createCheckout`, `getCheckout` and `expireCheckout` for
`checkout`); the others throw `PAYMENT_CAPABILITY_UNSUPPORTED`. It speaks
the ISO 4217 minor units of the module (`currencyExponent`), converting those of a provider that counts some currencies
otherwise (the `currency` of a `GatewayRefundInput` names the one of its amount), and the statuses of the module, sends the idempotency key of every write, normalizes its webhook events
into `GatewayEventData`, and throws a `PaymentError` (`PAYMENT_DECLINED`, `PAYMENT_REQUEST_INVALID`,
`PAYMENT_GATEWAY_UNAVAILABLE`, `PAYMENT_GATEWAY_FAILED`). Its module provides it by its driver name:

```ts
// module.ts
import { defineModule } from '@appweaver/common';
import { PaymentGateway } from '@appweaver/payments';

export default defineModule({
  name: '@acme/appweaver-adyen',
  requires: ['@appweaver/payments'],
  providers: [
    {
      contract: PaymentGateway,
      name: 'adyen',
      load: () => import('./adyen-gateway')
    }
  ]
});
```

A gateway then selects it with `"driver": "adyen"`. There is no `payments.provider` key: the gateways name their
drivers, so the drivers of several providers work side by side. Test it with `testPaymentGatewayContract` of
`@appweaver/testing` ([modules](./modules.md#testing-a-driver)).
