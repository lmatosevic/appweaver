# Webshop API

> Appweaver sample - Webshop API with catalog, cart checkout and order fulfillment

The backend of an online shop selling audio gear: a public catalog, customer accounts, a checkout reserving stock and
applying coupons, orders paid on the hosted page of a payment gateway (Stripe, or the built-in fake one) or in USDC
from the wallet of the customer, and a warehouse partner reporting shipments over an API key.
It runs on PostgreSQL with the TimescaleDB extension and Redis, the production-like setup of the samples.

## What it showcases

| Feature                                                                                                                                         | Where                                                                                                                  |
|-------------------------------------------------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------|
| PostgreSQL, and Redis for the cache, the rate limits, and the queue (docker-compose)                                                            | [`docker-compose.yml`](docker-compose.yml), [`appweaver.json`](appweaver.json)                                         |
| **Time series** of the products (price, stock, units sold) in a TimescaleDB hypertable, compressed and retained                                 | [`resources/product/model.ts`](src/resources/product/model.ts)                                                         |
| The points queued for a BullMQ worker once the checkout commits, and dropped with a failed one                                                  | [`features/catalog/product-history.ts`](src/features/catalog/product-history.ts)                                       |
| The lowest price of the last 30 days (EU Omnibus directive), from the price history                                                             | [`features/catalog/lowest-price-route.ts`](src/features/catalog/lowest-price-route.ts)                                 |
| A transactional checkout: conditional stock reservation, coupon redemption, price copy                                                          | [`features/checkout/checkout.ts`](src/features/checkout/checkout.ts)                                                   |
| Pure, unit tested pricing rules (cents, discounts, free shipping)                                                                               | [`features/checkout/pricing.ts`](src/features/checkout/pricing.ts)                                                     |
| **Payments** (`@appweaver/payments`, `@appweaver/stripe`): an order paid on the hosted page of Stripe, or of the built-in `fake` gateway without keys | [`features/payments/order-payments.ts`](src/features/payments/order-payments.ts), [`appweaver.json`](appweaver.json) |
| The payment events (`onPaymentEvent`) marking the order paid or failed, a cancelled order closing its payment page or refunding the payment | [`features/payments/order-payments.ts`](src/features/payments/order-payments.ts), [`features/orders/order-status.ts`](src/features/orders/order-status.ts) |
| **Blockchain** (`@appweaver/blockchain`, `@appweaver/ethereum`): an order paid in USDC, by a contract event listener matching the transfer to the wallet a customer linked with the wallet sign-in | [`features/payments/usdc-payments.ts`](src/features/payments/usdc-payments.ts), [`appweaver.json`](appweaver.json) |
| The built-in `mock` network in dev and in the tests: its USDC token, and a route playing the wallet of the customer | [`features/payments/usdc-mock-wallet.ts`](src/features/payments/usdc-mock-wallet.ts), [`usdc-payments.test.ts`](test/e2e/usdc-payments.test.ts) |
| A config section of the application (`shop`), read from `appweaver.json` and the `SHOP_*` variables | [`config.ts`](src/config.ts) |
| **API key** authentication for a machine client (the warehouse)                                                                                 | [`features/orders/order-routes.ts`](src/features/orders/order-routes.ts)                                               |
| An order state machine with conflict-safe transitions                                                                                           | [`features/orders/order-status.ts`](src/features/orders/order-status.ts)                                               |
| **OpenTelemetry**: one trace from the report of a payment through the job delivering its event to the order email, a custom span and metric, the logs exported | [`appweaver.json`](appweaver.json), [`features/payments/order-payments.ts`](src/features/payments/order-payments.ts) |
| A scheduled job cancelling unpaid orders, releasing their stock and closing their payment page | [`features/orders/unpaid-orders-job.ts`](src/features/orders/unpaid-orders-job.ts) |
| A public registration route with reCAPTCHA (when enabled) and rate limiting                                                                     | [`features/checkout/register-route.ts`](src/features/checkout/register-route.ts)                                       |
| Order emails from Handlebars templates in the language of the order (`en`, `de`), with custom helpers                                           | [`templates/emails/`](templates/emails), [`features/orders/order-emails.ts`](src/features/orders/order-emails.ts)      |
| The preferred language of the customer, copied onto the order at checkout unless the checkout asks for another                                  | [`features/checkout/checkout.ts`](src/features/checkout/checkout.ts)                                                   |
| Cache invalidation after writes made past the resource services                                                                                 | checkout, payments, and order status                                                                                   |
| Read restrictions: the storefront sees active products, customers their own orders                                                              | product and order policies                                                                                             |
| A `cuid(2)` string id for orders, and order lines copying the product at checkout                                                               | order and order item models                                                                                            |
| Case-insensitive text search (`mode: 'insensitive'`, PostgreSQL)                                                                                | [`resources/product/service.ts`](src/resources/product/service.ts)                                                     |
| Verified purchase reviews, and public rating aggregates                                                                                         | [`resources/review/service.ts`](src/resources/review/service.ts)                                                       |
| Sales reports through the aggregate route, CSV exports of orders and products                                                                   | order and product routes                                                                                               |
| Product image galleries with image processing                                                                                                   | [`resources/product/model.ts`](src/resources/product/model.ts)                                                         |
| An **AI support assistant** (`@appweaver/ai`, `@appweaver/openai`) looking up the orders and the catalog with tools                             | [`features/support/`](src/features/support/support-route.ts)                                                           |
| Application error codes (`OUT_OF_STOCK`, ...) documented per route, a taken email answered by the unique constraint                             | [`errors.ts`](src/errors.ts), [`features/checkout/register-route.ts`](src/features/checkout/register-route.ts)         |

## Getting started

Build the monorepo once from the repository root (`npm install && npm run build`), then in this directory:

```bash
cp .env.example .env                  # NODE_ENV=dev and the database password
docker compose up -d postgres redis   # PostgreSQL (TimescaleDB) on :5432, Redis on :6379
npm run migrate                       # apply the migrations
npm run seed                          # roles, staff, the catalog, coupons, and two customers
npm run dev                           # http://localhost:5002, Swagger UI at http://localhost:5002/swagger
```

`docker compose up` runs the whole stack instead, its containers setting the `DB_HOST` and `REDIS_HOST` the URLs of
`appweaver.json` reference to the `postgres` and `redis` services. The database password comes from `.env`.

The seeder prints the generated admin password (`admin@webshop.example.com`) and the **warehouse API key**; keep the
key, it is not shown again. The demo customers `olivia@example.com` and `daniel@example.com` sign in with `Passw0rd!`.
The coupons are `WELCOME10` (10 %), `SAVE5` (5 EUR off from 30 EUR), `LAUNCH25` (25 %, limited), and the expired
`SUMMER20`.

### Traces

The sample exports its OpenTelemetry traces, metrics and logs over OTLP (the `telemetry` of
[`appweaver.json`](appweaver.json), the `@appweaver/opentelemetry` module). Start Jaeger to look at them, on
http://localhost:16686:

```bash
docker compose up -d jaeger
```

Place an order, pay it, and open the trace of the request reporting the payment (`GET /payments/return/{id}` when the
customer comes back from the payment page, `POST /payments/webhooks/stripe` for a webhook of Stripe): the request with
its database operations, the job of the `payments` queue delivering the payment event, then, in the same trace, the
`order payment` span of [`order-payments.ts`](src/features/payments/order-payments.ts) and the order email. Every log
record carries the `trace_id` of its span, and an error response its `traceId`. Without Jaeger running the exports fail
silently, and the `test` environment turns telemetry off.

The emails are written to the log by the JSON mailer (the `mailer` of [`appweaver.json`](appweaver.json)), so the sample
needs no SMTP server. All the amounts are in cents.

## Try it out

```bash
# The catalog needs no account
curl -s localhost:5002/api/products/query -H 'content-type: application/json' \
  -d '{"sort":"price","size":20}' | jq '.items[] | {id, name, price, inStock, discountPercent}'

# Open an account, sign in, and place an order with a coupon
curl -s localhost:5002/api/register -H 'content-type: application/json' \
  -d '{"firstName":"Grace","lastName":"Lee","email":"grace@example.com","password":"Passw0rd!"}' | jq .id
TOKEN=$(curl -s localhost:5002/auth/login -H 'content-type: application/json' \
  -d '{"username":"grace@example.com","password":"Passw0rd!"}' | jq -r .accessToken)
curl -s localhost:5002/api/checkout -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{
  "items": [{ "product": 1, "quantity": 1 }, { "product": 6, "quantity": 2 }],
  "couponCode": "WELCOME10",
  "shippingAddress": { "recipient": "Grace Lee", "street": "250 Pine Street", "city": "Seattle", "postalCode": "98101", "country": "US" }
}' | jq '{id, number, status, subtotal, discount, shippingCost, total}'

# The order is Pending until it is paid: open the URL of its payment page in a browser, and pay
curl -s -X POST localhost:5002/api/orders/<id>/pay -H "authorization: Bearer $TOKEN" | jq -r .url

# A moment after the payment it is marked paid
curl -s localhost:5002/api/orders/<id> -H "authorization: Bearer $TOKEN" | jq '{status, paidAt}'

# The warehouse ships and delivers it with its API key
curl -s localhost:5002/api/orders/<id>/ship -H "x-api-key: $WAREHOUSE_KEY" -H 'content-type: application/json' \
  -d '{"carrier":"UPS","trackingNumber":"UPS123456789"}' | jq .status
curl -s -X POST localhost:5002/api/orders/<id>/deliver -H "x-api-key: $WAREHOUSE_KEY" | jq .status

# A review of the bought product is marked as a verified purchase
curl -s localhost:5002/api/reviews -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"product":1,"rating":5,"title":"Silence at last"}' | jq '{authorName, verifiedPurchase}'
```

The price, the stock and the units sold of every product are recorded as time series (`timeseries.provider:
timescale`): the application turns the `ProductSeries` table of the migrations into a hypertable when it starts, with
the compression and the retention of the `seriesOptions` of the product model. The admins read them back by bucket:

```bash
ADMIN=$(curl -s localhost:5002/auth/login -H 'content-type: application/json' \
  -d '{"username":"admin@webshop.example.com","password":"<printed by the seeder>"}' | jq -r .accessToken)

# The units sold per day of a product, and its stock at the end of each day
curl -s "localhost:5002/api/products/1/series?fields=sold&bucket=1d&aggregate=sum" -H "authorization: Bearer $ADMIN"
curl -s "localhost:5002/api/products/1/series?fields=stock&bucket=1d&aggregate=last" -H "authorization: Bearer $ADMIN"

# The weekly sales of a whole category
curl -s localhost:5002/api/products/series/query -H "authorization: Bearer $ADMIN" -H 'content-type: application/json' \
  -d '{"filter":{"category":{"slug":"headphones"}},"fields":["sold"],"bucket":"1w","aggregate":"sum"}'

# The storefront shows the lowest price of the last 30 days beside a discount
curl -s localhost:5002/api/products/1/lowest-price
```

## Payments

`POST /api/checkout` places the order as `Pending`, and `POST /api/orders/{id}/pay` opens the hosted page of the
payment gateway for it ([`order-payments.ts`](src/features/payments/order-payments.ts)), with the total of the order
in EUR and the order as the `reference` of the payment. `@appweaver/payments` receives and verifies the webhooks of the
gateway, keeps the `Payment` records, and announces what happened with its payment events, which move the order:

| Event               | Order                                                                                    |
|---------------------|------------------------------------------------------------------------------------------|
| `payment.succeeded` | `Paid`, with the confirmation email. An order closed in the meantime is refunded instead |
| `payment.canceled`  | `PaymentFailed`, its stock and coupon released: the payment page expired unpaid          |

A declined card leaves the order `Pending`, the customer tries again on the same page. Cancelling an order
(`POST /api/orders/{id}/cancel`, or the job cancelling the orders unpaid for 30 minutes) closes its payment page at the
gateway, and refunds a payment already made. The customers read their payments on `GET /api/payments`, the admins
those of everyone (`payments.routes.enabled`). The emails of the module are off (`payments.emails.enabled: false`), the
sample writing its own order emails, and so are the recurring payments (`payments.subscriptions.enabled: false`), so
the sample has no tables of plans, subscriptions and invoices.

### The fake gateway

Without the keys of a gateway the payments run on the built-in `fake` one, which moves no money: its payment page
(`/payments/fake/checkout/...`) has a **Pay** and a **Cancel** link. It exists outside of production only, and the
end-to-end tests pay on it.

### Stripe

The orders are paid on Stripe Checkout once the keys of a Stripe **sandbox** (test mode) are in `.env`:

1. Copy the secret key (`sk_test_...`) and the publishable key (`pk_test_...`) of the sandbox from the Stripe dashboard
   (Developers > API keys).
2. Forward the webhooks of the sandbox to the sample with the [Stripe CLI](https://docs.stripe.com/stripe-cli), which
   prints the signing secret (`whsec_...`) of the forwarded events. Keep it running in a terminal of its own for as
   long as the payments are tested:

   ```bash
   stripe login           # once, signs the CLI in to the sandbox
   npm run stripe:listen  # stripe listen --all-snapshot --forward-to localhost:5002/payments/webhooks/stripe
   ```

3. Set the three values in `.env`, and start the sample again:

   ```bash
   PAYMENTS_GATEWAYS_STRIPE_SECRET_KEY=sk_test_...
   PAYMENTS_GATEWAYS_STRIPE_PUBLIC_KEY=pk_test_...
   PAYMENTS_GATEWAYS_STRIPE_WEBHOOK_SECRET=whsec_...
   ```

`POST /api/orders/{id}/pay` then returns a `https://checkout.stripe.com/...` page. Pay on it with a
[test card](https://docs.stripe.com/testing), any future expiry date and any CVC:

| Card                  | Result                                                                |
|-----------------------|-----------------------------------------------------------------------|
| `4242 4242 4242 4242` | Paid: the order becomes `Paid`                                        |
| `4000 0025 0000 3155` | 3D Secure: paid once the challenge is confirmed                       |
| `4000 0000 0000 9995` | Declined (insufficient funds): the order stays `Pending`, try another |

Stripe sends the customer back to `payments.successUrl` ([`public/payment.html`](public/payment.html), where a shop
frontend would stand; `SHOP_URL` sets its origin), and reports the payment with a webhook, which `npm run
stripe:listen` shows arriving. Cancel the paid order to see its refund in the dashboard. The configured gateway is the default one, so
nothing in the code names Stripe: the keys of another gateway in its place, and the orders are paid there. In
production the webhook endpoint is added in the dashboard instead (`https://<host>/payments/webhooks/stripe`, see the
payments reference of the skill for its events), and the keys are the live ones.

### Paying in USDC

An order is also paid with a transfer of USDC, the stablecoin, from a wallet of the customer
([`usdc-payments.ts`](src/features/payments/usdc-payments.ts)), through `@appweaver/blockchain`:

1. The customer links a wallet to their account by signing a message with it, the wallet sign-in of the module
   (`blockchain.auth.enabled`): `POST /auth/wallet/link/challenge` returns the message, `POST /auth/wallet/link` takes
   its signature and the password of the account. They may then sign in with the wallet too (`/auth/wallet/login`).
2. `POST /api/orders/{id}/pay/usdc` returns what the order costs, the address of the shop and the token to send. The
   amount is quoted once, at `shop.usdcPerEur`, and kept on the order (`usdcAmount`, in the base units of the token:
   amounts are integers on a chain as they are cents in the shop).
3. The customer sends the transfer from their wallet. The shop listens to the `Transfer` events of the token to its
   address (`onContractEvent`): the events job of the module reads them every 15 seconds, once their block has the
   confirmations of the network, and hands each one to the shop at least once.
4. The transfer pays the oldest pending order of the customer owning the sending wallet
   (`BlockchainService.findWalletUser`) that was quoted at exactly its amount. The order keeps the transfer (`usdcTransfer`, unique), so one transfer never pays two orders, and a payment
   page the customer opened too is closed.

The shop has one address, not one per order, which is why a transfer is matched by its sender and its amount: a
transfer of another wallet or another amount, or one arriving after its order was cancelled, is logged and left to the
staff. The address only receives, so the server holds no key and sends nothing (`blockchain.transactions.enabled:
false`): an order paid in USDC that is cancelled is refunded by hand.

Without a network in the config the module runs on its built-in `mock` one, a chain kept in the process, outside of
production only. [`usdc-mock-wallet.ts`](src/features/payments/usdc-mock-wallet.ts) deploys the token on it and adds a
route playing the wallet of the customer, as the `fake` gateway has its page:

```bash
# Link a wallet: the mock network computes a signature from the address and the message, so any address signs
WALLET=0x00000000000000000000000000000000000000a1
MESSAGE=$(curl -s localhost:5002/auth/wallet/link/challenge -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d "{\"address\":\"$WALLET\"}" | jq -r .message)
SIGNATURE=$(node -e "console.log(require('@appweaver/blockchain').mockSignature(...process.argv.slice(1)))" \
  "$WALLET" "$MESSAGE")
curl -s localhost:5002/auth/wallet/link -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d "$(jq -n --arg m "$MESSAGE" --arg s "$SIGNATURE" '{message: $m, signature: $s, password: "Passw0rd!"}')" | jq

# What a pending order costs in USDC, and where to send it
curl -s -X POST localhost:5002/api/orders/<id>/pay/usdc -H "authorization: Bearer $TOKEN" | jq

# On the mock network only: the wallet sends it, in a block made final at once
curl -s -X POST localhost:5002/api/orders/<id>/pay/usdc/mock -H "authorization: Bearer $TOKEN" | jq

# Paid once the events job has read the transfer, within 15 seconds
curl -s localhost:5002/api/orders/<id> -H "authorization: Bearer $TOKEN" | jq '{status, usdcAmount, usdcTransfer}'
```

On a real network a wallet signs the message (`personal_sign`) and sends the transfer. Set the network, the address
of USDC on it and the address of the shop in `.env`, i.e. for [Base Sepolia](https://faucet.circle.com), where Circle
gives test USDC away:

```bash
BLOCKCHAIN_NETWORKS_BASE_SEPOLIA_RPC_URLS=https://sepolia.base.org
BLOCKCHAIN_CONTRACTS_USDC_ADDRESS=0x036CbD53842c5426634e7929541eC2318f3dCF7e
SHOP_USDC_RECEIVER=0x...
```

The only configured network is the default one, so nothing in the code names it. In production the sample starts only
with these three set: the `mock` network is refused there, and `shop.usdcReceiver` has no default, so no customer is
ever sent an address nobody owns. Use the RPC URL of a provider instead of the rate limited public node, and mind
that the listener handles a transfer after the confirmations of the network (`blockchain.confirmations`, `3`).

## Support assistant

A signed-in customer asks the support assistant about their orders and the catalog, in any language. It is
`AiService` of `@appweaver/ai` calling the `support` model alias with three tools
([`support-tools.ts`](src/features/support/support-tools.ts)), `listMyOrders`, `getOrder` and `searchProducts`,
which run as the customer, so the order and product policies keep it to their own orders and the active products. The
system prompt is a Handlebars template, [`templates/prompts/support.md.hbs`](templates/prompts/support.md.hbs).

| Environment | `support` alias       | Endpoint                                                       |
|-------------|-----------------------|----------------------------------------------------------------|
| `dev`       | `local:qwen3.5:9b`    | A local [Ollama](https://ollama.com), `ollama pull qwen3.5:9b` |
| production  | `openai:gpt-4.1-mini` | OpenAI, with `OPENAI_API_KEY`                                  |
| `test`      | `mock:echo`           | The built-in mock, scripted by the tests                       |

Any OpenAI-compatible server works through `@appweaver/openai`: `AI_ALIASES_SUPPORT=openai:gpt-4.1-mini` in `.env`
switches the development to OpenAI, and an OpenRouter endpoint is a `"preset": "openrouter"` beside the others.

```bash
TOKEN=$(curl -s localhost:5002/auth/login -H 'content-type: application/json' \
  -d '{"username":"olivia@example.com","password":"Passw0rd!"}' | jq -r .accessToken)

# The whole answer, with the tools it looked things up with
curl -s localhost:5002/api/support/chat -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"message":"Where is my last order, and what was in it?"}' | jq

# The same answer streamed as Server-Sent Events, the earlier turns sent along by the client
curl -sN localhost:5002/api/support/chat/stream -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"message":"Kann ich sie noch stornieren?","history":[{"role":"user","content":"Where is my last order?"},
       {"role":"assistant","content":"Your order WS-2026-000042 is paid and waiting to ship."}]}'
```

## Tests

```bash
npm run test  # unit tests
npm run e2e   # end-to-end tests, against the webshop-api-test database of the TimescaleDB container
```

The end-to-end tests need the PostgreSQL container running, while Redis is replaced by in-memory implementations and
the payments run on the `fake` gateway and the `mock` blockchain network (see the `test` environment of
[`appweaver.json`](appweaver.json)).

## License

UNLICENSED
