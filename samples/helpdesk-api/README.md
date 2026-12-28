# Helpdesk API

> Appweaver sample - Helpdesk API with support tickets, SLAs and integrations

A customer support desk in the spirit of Zendesk or Freshdesk: tickets from a public form and from other systems,
customers without accounts, automatic assignment to agents, SLA targets with escalation, internal notes, and long
threads read page by page, and the workload of the teams over time. It runs on MySQL (MariaDB) without Redis.

## What it showcases

| Feature                                                                                    | Where                                                                                                             |
|--------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------|
| MySQL through the MariaDB adapter (docker-compose), long texts stored as `MEDIUMTEXT`      | [`docker-compose.yml`](docker-compose.yml), [`ticket-message/model.ts`](src/resources/ticket-message/model.ts)    |
| Redis-free: in-memory cache, rate limits, and queue, with the mailer and the scheduler     | [`appweaver.json`](appweaver.json)                                                                                |
| A non-auth model (customers) connected-or-created by email through a relation input        | [`resources/ticket/model.ts`](src/resources/ticket/model.ts)                                                      |
| Tags created on the fly, matched by their slug                                             | [`resources/ticket/model.ts`](src/resources/ticket/model.ts)                                                      |
| A create-only virtual input (`description`) turned into the opening message                | [`resources/ticket/service.ts`](src/resources/ticket/service.ts)                                                  |
| A public form route with reCAPTCHA (when enabled) and rate limiting                        | [`features/intake/support-form-route.ts`](src/features/intake/support-form-route.ts)                              |
| **API key** integrations limited to the tickets they opened                                | [`resources/ticket/policy.ts`](src/resources/ticket/policy.ts)                                                    |
| Internal notes hidden by read restrictions, and write restrictions per caller type         | [`resources/ticket-message/policy.ts`](src/resources/ticket-message/policy.ts)                                    |
| Least-loaded automatic assignment on the ticket `create` event                             | [`features/assignment/auto-assign.ts`](src/features/assignment/auto-assign.ts)                                    |
| SLA deadlines from a policy table, and a scheduled escalation job                          | [`features/sla/`](src/features/sla/escalation-job.ts)                                                             |
| Service hooks moving the ticket status with every reply, and notifying the customer        | [`resources/ticket-message/service.ts`](src/resources/ticket-message/service.ts)                                  |
| Emails and text messages (Twilio) sent through one interface, `MessagingService.sendBulk`  | [`features/notifications/ticket-notifications.ts`](src/features/notifications/ticket-notifications.ts)            |
| A listener adding the text message of a customer to their ticket (`onMessage`)             | [`features/intake/sms-replies.ts`](src/features/intake/sms-replies.ts)                                            |
| The sent and the received messages checked in the tests on the `memory` channels           | [`test/e2e/notifications.test.ts`](test/e2e/notifications.test.ts), [`sms-replies.test.ts`](test/e2e/sms-replies.test.ts) |
| Cursor pagination through long message threads                                             | [`test/e2e/conversation.test.ts`](test/e2e/conversation.test.ts)                                                  |
| Message attachments (array files) and a computed `overdue` flag                            | message and ticket models                                                                                         |
| OAuth2 sign-in limited to existing staff (`checkOAuth2User`)                               | [`resources/user/service.ts`](src/resources/user/service.ts)                                                      |
| Optional 2FA by SMS (Twilio), authenticator app or email, enabled by SMS for the admin     | [`004-enable-admin-sms-2fa.ts`](database/seeders/004-enable-admin-sms-2fa.ts), [`appweaver.json`](appweaver.json) |
| **Time series** of the teams (open, unassigned, overdue tickets) in a MySQL table          | [`resources/team/model.ts`](src/resources/team/model.ts)                                                          |
| A scheduled job recording the workload of every team every 15 minutes                      | [`features/metrics/team-metrics-job.ts`](src/features/metrics/team-metrics-job.ts)                                |
| Staff-only series queries, by bucket and across the teams of a filter, a 400 day retention | [`resources/team/routes.ts`](src/resources/team/routes.ts)                                                        |

## Getting started

Build the monorepo once from the repository root (`npm install && npm run build`), then in this directory:

```bash
cp .env.example .env         # NODE_ENV=dev and the database password
docker compose up -d mysql   # MariaDB on :3306
npm run migrate              # apply the migrations
npm run seed                 # roles, teams, agents, the SLA policies, and demo tickets
npm run dev                  # http://localhost:5004, Swagger UI at http://localhost:5004/swagger
```

`docker compose up` runs the whole stack instead, its containers setting the `DB_HOST` the URL of `appweaver.json`
references to the `mysql` service. The database password comes from `.env`.

The seeder prints the generated admin password (`admin@helpdesk.example.com`) and the **status page API key**; keep
the key, it is not shown again. The agents `nicole@`, `ethan@`, `laura@`, and `tom@helpdesk.example.com` (Tom is away)
sign in with `Passw0rd!`. The demo ticket `HD-DEMO02` is past its resolution target, so the escalation job raises it
within five minutes of starting the server.

The application connects as the `helpdesk-api` user, which [`database/mariadb-init.sh`](database/mariadb-init.sh) grants
every database when the container first initializes its volume, since Prisma Migrate creates a shadow database next to
it. The emails are written to the log by the JSON mailer (the `mailer` of [`appweaver.json`](appweaver.json)), so the
sample needs no SMTP server.

### Two-factor authentication

2FA is optional: an agent enables the `Sms`, `Totp` (an authenticator app) or `Email` method on their own (see the 2FA
routes in Swagger), while the admin signs in with a code sent by SMS. The `004` seeder verifies the `ADMIN_PHONE_NUMBER`
of `.env` and enables the
SMS method of the admin; without it, the admin verifies a number and enables the method themselves. In development the
codes are written to the log by the JSON SMS sender, unless `.env` selects Twilio:

```bash
SMS_PROVIDER=twilio
SMS_TWILIO_ACCOUNT_SID=AC...
SMS_TWILIO_AUTH_TOKEN=...
SMS_SENDER=+1...                # a number of the Twilio account
ADMIN_PHONE_NUMBER=+385...      # E.164 format
```

A Twilio trial account is enough to try it: buy a US number with the SMS capability (paid from the trial credit) as
`SMS_SENDER`, enable the country of `ADMIN_PHONE_NUMBER` in Messaging → Settings → Geo permissions, and text only the
verified numbers (Phone Numbers → Verified Caller IDs).

The sign-in of the admin then answers with tokens of the `twoFactor` scope, exchanged for the full ones with the code:

```bash
TOKEN=$(curl -s localhost:5004/auth/login -H 'content-type: application/json' \
  -d '{"username":"admin@helpdesk.example.com","password":"<admin password>"}' | jq -r .accessToken)
CHALLENGE=$(curl -s localhost:5004/auth/account/two-factor/challenge -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{}' | jq -r .challengeId)
OTT=$(curl -s localhost:5004/auth/account/two-factor/verify -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d "{\"challengeId\":\"$CHALLENGE\",\"code\":\"<code from the SMS>\"}" | jq -r .token)
curl -s localhost:5004/auth/exchange-token -H 'content-type: application/json' -d "{\"token\":\"$OTT\"}" | jq .
```

The `Totp` method needs the `SECURITY_ACCOUNT_TWO_FACTOR_TOTP_ENCRYPTION_KEY` of `.env`, any secret text, which encrypts the
secrets of the authenticator apps in the database; without it the method is not offered. Keep the key once users have
enabled the method, since their secrets cannot be decrypted with another one. An agent adds the app with the
`otpauthUrl` of the setup, shown as a QR code, and confirms it with a first code:

```bash
curl -s -X POST localhost:5004/auth/account/two-factor/totp/setup -H "authorization: Bearer $TOKEN" | jq .otpauthUrl
curl -s localhost:5004/auth/account/two-factor/totp/confirm -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"code":"<code from the app>"}'
```

[`.env.test`](.env.test) selects the JSON SMS sender over `.env`, so the tests never send a real SMS.

### Notifications by email and SMS

The notifications of a ticket go out through `MessagingService` of `@appweaver/messaging`, an email and a text
message alike: its built-in `email` channel sends through the mailer and its `sms` channel is the Twilio number, the
same account as the 2FA codes, both by a job of the `messaging-send` queue.

| When                                    | Email                  | Text message                               |
|-----------------------------------------|------------------------|--------------------------------------------|
| A ticket is opened                      | The customer           | The customer, when they left a `phone`     |
| An agent replies (not an internal note) | The customer           | The customer, when they left a `phone`     |
| A ticket is escalated                   | The team of the ticket | The assignee, when their phone is verified |

Both channels store what they send (`messaging.sentHistory.enabled` and the `storeSent` of each in
[`appweaver.json`](appweaver.json)): an `OutboundMessage` record per email and text message, with its recipient, its
content and whether the provider took it (`sent`, `failed`, or `retrying` between two attempts). The records are kept
for 180 days and up to 10 000 per channel (`messaging.sentHistory`), the text messages for 30 days
(`sentHistoryRetention` of the `sms` channel); the 2FA codes go through `SmsService` and are never stored.

### Replies by SMS

The `sms` channel also receives: a text message a customer sends to the number is added to their ticket as their
reply, which puts the ticket back in the queue of the agent
([`features/intake/sms-replies.ts`](src/features/intake/sms-replies.ts)). The customer is matched by the number the
message came from, and the ticket is the one the message quotes (`HD-7K2Q9X`), otherwise their latest one that is not
closed. The message of a number without a ticket is only logged.

`@appweaver/messaging` stores every received message and hands it to the listener by a job of its queue, again after
a failure, so the reply is written by the reference of its text message (`sms:<the ID of Twilio>`), never twice.

In development the channel is a `memory` one: the emails are written to the log by the JSON mailer, the text messages
are kept in the `OutboundMessage` table, and a received one is posted to the webhook of the channel:

```bash
curl -s localhost:5004/messaging/webhooks/sms -H 'content-type: application/json' \
  -d "{\"kind\":\"sms\",\"providerMessageId\":\"dev-$(date +%s)\",\"from\":\"+15005550006\",\"text\":\"It arrived today, thanks!\"}"
```

The memory channel numbers its messages from 1 in every run, so the request names an ID of its own: a message with
the ID of a stored one is taken as received before. In the tests a message is delivered with
`memoryMailbox('sms').deliver()` and what was sent is read with `memoryMailbox('sms').sent()`.

With a Twilio account, `.env` selects the real channel beside the `SMS_*` variables of the 2FA:

```bash
MESSAGING_CHANNELS_SMS_DRIVER=twilio
# Without a public URL: read the new messages from Twilio every 10 seconds
MESSAGING_CHANNELS_SMS_RECEIVE=poll
MESSAGING_POLLING_INTERVAL=10s
```

In production Twilio posts the messages instead: set the webhook of the number ("A message comes in") to
`https://<host>/messaging/webhooks/sms`, method `POST`, and `MESSAGING_WEBHOOKS_PUBLIC_URL` to `https://<host>` when
the application is behind a proxy, since Twilio signs the URL it calls.

## Try it out

```bash
# Anyone opens a ticket through the support form, and gets the reference back. With a phone number the customer
# is also texted about the ticket and its replies, and answers by a text message. The number of the first request
# is kept, as anyone knowing an email can send the form
curl -s localhost:5004/api/support/tickets -H 'content-type: application/json' -d '{
  "name": "Zoran", "email": "zoran@example.com", "phone": "+15005550006",
  "subject": "Order not arrived", "description": "My order from last week has not arrived yet."
}'

# Another system opens tickets with its API key, tags included
curl -s localhost:5004/api/tickets -H "x-api-key: $STATUS_PAGE_KEY" -H 'content-type: application/json' -d '{
  "subject": "API latency above target", "description": "p95 latency is above 2 seconds.", "priority": "High",
  "customer": { "email": "ops@globex.example.com", "name": "Globex Ops" },
  "tags": [{ "name": "Outage", "slug": "outage" }, { "name": "Latency", "slug": "latency" }]
}' | jq '{id, reference, tags: [.tags[].slug]}'

# An agent sees who got what, replies, and leaves an internal note
TOKEN=$(curl -s localhost:5004/auth/login -H 'content-type: application/json' \
  -d '{"username":"ethan@helpdesk.example.com","password":"Passw0rd!"}' | jq -r .accessToken)
curl -s localhost:5004/api/tickets/query -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"filter":{"status":["New","Open"]},"sort":"resolutionDueAt"}' | jq '.items[] | {reference, priority, assignee: .assignee.name, overdue}'
curl -s localhost:5004/api/messages -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"ticket":"<id>","body":"We are looking into it."}' > /dev/null
curl -s localhost:5004/api/messages -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"ticket":"<id>","body":"The cache cluster is degraded.","internal":true}' > /dev/null

# The integration never sees the internal note
curl -s localhost:5004/api/messages/query -H "x-api-key: $STATUS_PAGE_KEY" -H 'content-type: application/json' \
  -d '{"filter":{"ticket":"<id>"}}' | jq '[.items[] | {body, internal}]'

# A long thread is read page by page: send the nextCursor back until there is none
curl -s localhost:5004/api/messages/query -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"filter":{"ticket":"<id>"},"sort":"createdAt","size":2}' | jq '{bodies: [.items[].body], nextCursor}'
```

The workload of every team is written every 15 minutes to the `TeamSeries` table the `series` fields of the team model
add to the Prisma schema (the `database` provider of `timeseries.provider: auto`). The points older than the 400 days
of `seriesOptions.retention` are deleted every hour, and the points of a team with it.

```bash
# The open and overdue tickets of a team by hour, and its latest point
curl -s "localhost:5004/api/teams/1/series?fields=open,overdue&bucket=1h&aggregate=max" -H "authorization: Bearer $TOKEN"
curl -s "localhost:5004/api/teams/1/series?aggregate=last" -H "authorization: Bearer $TOKEN"

# The share of the day each team spent with an overdue ticket
curl -s localhost:5004/api/teams/series/query -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"filter":{},"fields":["breached"],"bucket":"1d"}'
```

## Tests

```bash
npm run test  # unit tests
npm run e2e   # end-to-end tests, against the helpdesk-api-test database of the MariaDB container
```

## License

UNLICENSED
