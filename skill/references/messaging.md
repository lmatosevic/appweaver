# Messaging (received and sent messages)

`@appweaver/messaging` receives the messages sent **to** the application: the emails of a mailbox, the text messages
of a phone number, the messages of a messenger account. It reads them on demand through `MessagingService`, and hands
the new ones to the listeners of `onMessage` as they arrive, through the queue or directly.

It also [sends](#sending-messages) on any channel through one interface, `MessagingService.send`: WhatsApp, Facebook
Messenger, Slack and the other messengers, and emails and text messages too, queued, awaited or in bulk. `EmailService`
([mailer](./mailer.md)) and `SmsService` ([sms](./sms.md)) stay as they are, with everything only an email or an
SMS has.

| Package                | Holds                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `@appweaver/messaging` | `MessagingService`, `onMessage`, the stored inbox, the webhooks, the built-in `memory`, `email` and `sms` drivers        |
| `@appweaver/imap`      | The `imap` driver: a mailbox of an email account over IMAP (ImapFlow), with IDLE                                         |
| `@appweaver/twilio`    | The `twilio` driver: receives and sends the SMS, WhatsApp and Messenger messages of a Twilio sender (and the SMS sender) |
| `@appweaver/slack`     | The `slack` driver: receives and sends the messages, mentions, threads and files of the conversations of a Slack app     |

```sh
npx weaver module add messaging        # @appweaver/messaging and @appweaver/imap
npm install @appweaver/twilio          # the Twilio channel, already there with the sms module
npm install @appweaver/slack           # the Slack channel
```

The module needs no other module. With `@appweaver/data` the messages of the listeners are stored and handed out
(the **inbox**), with `@appweaver/web` a provider posts its messages to a webhook. Without `@appweaver/data` only the
reading on demand works, and a registered listener fails the startup.

## Channels

A channel is one place the messages arrive at or are sent from, configured by name in `messaging.channels` and
reached by its `driver`.
Several channels are used at once, also of the same driver.

```json
{
  "messaging": {
    "channels": {
      "inbox": {
        "driver": "imap",
        "host": "imap.example.com",
        "username": "me@example.com",
        "password": "${INBOX_PASSWORD}",
        "afterReceive": "seen"
      },
      "sms": { "driver": "twilio", "address": "+15005550006" }
    }
  }
}
```

Every property is also its own environment variable: `MESSAGING_CHANNELS_INBOX_HOST`,
`MESSAGING_CHANNELS_INBOX_PASSWORD`, and every option of the driver one more:
`MESSAGING_CHANNELS_INBOX_OPTIONS_TLS_REJECT_UNAUTHORIZED=false` (`true` and `false` are read as booleans, any other
value as a string). The name of a channel is stored with every message, so it has at most 64 characters and is never
renamed once it was used.

| Property                 | Default                 | Description                                                                                                                                                                                                   |
| ------------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `driver`                 | the name of the channel | `imap`, `twilio`, `slack`, `email`, `sms`, `memory`, or the name of a custom driver                                                                                                                           |
| `host`, `port`, `secure` | TLS on `993`            | The server of the account (`imap`)                                                                                                                                                                            |
| `username`, `password`   | -                       | The account. For `twilio` the account SID and the auth token, `sms.twilio.*` by default                                                                                                                       |
| `token`                  | -                       | An access token instead of the password, where the provider asks for OAuth2. For `slack` the bot token of the app (`xoxb-...`)                                                                                |
| `webhookSecret`          | -                       | What the webhook of the channel is signed with, when it is not the password (`twilio`: the auth token, `slack`: the signing secret)                                                                           |
| `address`                | -                       | The address or number the channel receives on and sends from, i.e. one Twilio number of an account with several, or `whatsapp:+14155238886`. For `slack` the ID of the one conversation it receives and reads |
| `mailbox`                | `INBOX`                 | The mailbox (folder) read (`imap`)                                                                                                                                                                            |
| `receive`                | `auto`                  | How new messages arrive: `watch`, `poll`, `webhook`, `none`, or `auto` for the fastest way of the driver                                                                                                      |
| `startFrom`              | `now`                   | Where a channel read for the first time starts: `now`, `unseen`, `beginning` (the default of `memory`)                                                                                                        |
| `afterReceive`           | `none`                  | What is done at the provider with a stored message: `seen`, `delete`, `move:<mailbox>`                                                                                                                        |
| `timeout`                | `messaging.timeout`     | The timeout of a connection or a request                                                                                                                                                                      |
| `options`                | `{}`                    | Options of the driver, i.e. `{ "tlsRejectUnauthorized": false }` for a test server                                                                                                                            |

`startFrom: now` (the default) never handles the messages that were already there, so adding a listener to a
mailbox with years of emails handles only the new ones. `unseen` handles the unread ones that were already there,
then every message arriving after the first read, read or not. Only the messages a listener takes are stored and
acknowledged with `afterReceive`; the rest of the mailbox is left untouched.

`afterReceive` runs once a message is stored, before its handlers: a moved message is stored with the ID and the
mailbox it has after the move, so a handler still reads its files, where the files of a message of
`afterReceive: delete` are gone at the provider (only what is stored of it is left).

### Capabilities and how a channel receives

| Driver   | `fetch` | `poll` | `watch`    | `webhook` | `acknowledge` | `send` | `receive: auto` |
| -------- | ------- | ------ | ---------- | --------- | ------------- | ------ | --------------- |
| `imap`   | yes     | yes    | yes (IDLE) | no        | yes           | no     | `watch`         |
| `twilio` | yes     | yes    | no         | yes       | no            | yes    | `webhook`       |
| `slack`  | yes     | yes    | no         | yes       | no            | yes    | `webhook`       |
| `email`  | no      | no     | no         | no        | no            | yes    | `none`          |
| `sms`    | no      | no     | no         | no        | no            | yes    | `none`          |
| `memory` | yes     | yes    | yes        | yes       | yes           | yes    | `watch`         |

- **watch**: the driver keeps a connection telling of a new message at once (IMAP IDLE), reconnecting by itself. The
  channel is also read every `messaging.pollingInterval`, in case the connection missed one.
- **poll**: the channel is read every `messaging.pollingInterval` (`1m`) by the `messagingPoll` maintenance job.
- **webhook**: the provider posts to `<publicUrl>/messaging/webhooks/<channel>` (needs `@appweaver/web`), the
  signature of every request checked by the driver. `messaging.webhooks.publicUrl` (default `APP_HOSTNAME`) is the
  URL the provider signs, so set it behind a proxy. The route answers `404` for a channel that is not configured,
  has `receive: none` or a driver without webhooks, telling nothing of the channels to its unauthenticated callers.
- A call of a capability a driver lacks throws `MESSAGING_CAPABILITY_UNSUPPORTED`, and a `receive` it cannot do
  fails the startup.

With several instances, each receiving one watches and polls; a lock and the cursor of the channel keep a message
from being stored twice. Set `MESSAGING_RECEIVE_ENABLED=false` in the instances that only serve the API or run the
queue workers.

## Listening for messages

`onMessage` registers a listener when the application starts, in a file of its `main` part. A message reaches every
listener of its channel whose filter it passes.

```ts
// src/listeners.ts, imported when the application starts
import { onMessage } from '@appweaver/messaging';
import { orderService } from '../resources/order/service';

onMessage(
  {
    name: 'amazon-shipped',
    channel: 'inbox',
    filter: { from: 'amazon.com', subject: 'has shipped' }
  },
  async (message, { attempt }) => {
    const [, trackingNumber] =
      /Tracking (?:ID|number):\s*(\S+)/i.exec(message.text ?? '') ?? [];
    await orderService.create({
      data: {
        externalId: message.providerMessageId,
        carrier: 'courier',
        trackingNumber,
        shippedAt: message.receivedAt
      }
    });
  }
);
```

| Option                 | Description                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `name`                 | Required and unique, at most 255 characters. Stored with every delivery, so it is not renamed while deliveries are pending |
| `channel`              | A channel or a list of them, every channel without it                                                                      |
| `filter`               | The rules below, every given rule having to match                                                                          |
| `delivery`             | `queue`, `direct` or `auto` (default `messaging.inbox.delivery`)                                                           |
| `queue`, `concurrency` | A queue of its own instead of the shared `messaging` queue, and the jobs of it a worker runs at once                       |
| `attempts`             | The attempts before the delivery is failed (default `messaging.inbox.maxAttempts`, `5`)                                    |

| Filter rule         | Matches                                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `kind`              | `email`, `sms`, `whatsapp`, `messenger`, `slack`, or the kind of a custom driver                                                    |
| `from`, `to`        | An address as a whole (`+385911234567`), its domain with subdomains (`amazon.com`), a `*` pattern (`ship-*@amazon.*`) or a `RegExp` |
| `subject`, `text`   | A part of the value without its case, a `*` pattern or a `RegExp`                                                                   |
| `hasAttachments`    | Whether the message has files                                                                                                       |
| `skipAutoSubmitted` | `true` leaves out the emails a program sent: auto-replies, bounces, mailing lists                                                   |
| `match`             | `(message) => boolean`, run last, for anything else                                                                                 |

Each rule takes one value or a list (any of them matching).

### Delivery: queue or direct

- **queue** (the default with a queue provider): a job of the `messaging` queue per message and listener, run by any
  instance with `messaging.queueConcurrency` jobs at once, retried by the queue with a growing delay. For the
  listeners with many messages or slow handlers; give one its own `queue` and `concurrency` to keep it from the
  others.
- **direct**: the handler runs in the process that received the message, one message of a listener at a time, right
  after the message is stored. For a few messages and a quick handler, and for an application without a queue.

Either way the message is stored first, and a delivery is retried until its handler returns: a failing or interrupted
one is handed out again by the `messagingRedeliver` job, and after its `attempts` the delivery is marked as `failed`
(logged as an error). **A handler is idempotent**: it may run more than once for a message, i.e. after a process
stopped in the middle of it, so write by a unique key (`message.providerMessageId`, or `message.id`, the ID of the
stored record). It never runs twice at the same time: the worker running it holds the delivery, however long the
handler takes, and the delivery of a process that stopped is handed out again a minute later.

```sh
npx weaver run messaging-replay          # hands every failed message out again, once the cause is fixed
npx weaver run messaging-replay <id>     # the failed deliveries of one stored message
npx weaver run messaging-sync [channel]  # reads the new messages now
```

### The message

```ts
type ReceivedMessage = {
  id: string; // the InboundMessage record
  channel: string;
  kind: string; // 'email' | 'sms' | 'whatsapp' | 'slack' | ...
  providerMessageId: string; // unique within its channel
  from: { address: string; name?: string };
  to: { address: string; name?: string }[];
  receivedAt: Date;
  threadId?: string; // the first email of the conversation, the thread of a Slack message
  subject?: string;
  text?: string;
  html?: string;
  attachments?: {
    id: string;
    contentType: string;
    filename?: string;
    size?: number;
    contentId?: string;
  }[];
  email?: {
    messageId?;
    inReplyTo?;
    references?;
    cc?;
    replyTo?;
    headers;
    autoSubmitted;
    mailbox?;
    flags?;
  };
  providerData?: Record<string, unknown>;
};
```

The bodies are stored up to `messaging.storedBodyMaxLength` (`1000000` characters) each. The files are stored as their
description only; their content is read from the provider when asked for:

```ts
const file = await inject(MessagingService).attachment(
  message.channel,
  message.providerMessageId,
  '1'
);
await storage.write(`invoices/${file.filename}`, file.content);
```

The HTML of an email is content of a stranger: never render it unsanitized, and treat links and files as untrusted.

## Reading on demand

`MessagingService` reads a channel at its provider without storing anything, with or without listeners:

```ts
import { inject } from '@appweaver/core';
import { MessagingService } from '@appweaver/messaging';

const messaging = inject(MessagingService);

const { items, cursor } = await messaging.fetch('inbox', {
  from: 'amazon.com',
  unseen: true,
  limit: 20
});
const next = await messaging.fetch('inbox', {
  from: 'amazon.com',
  unseen: true,
  limit: 20,
  cursor
});
const message = await messaging.get('inbox', items[0].providerMessageId);
await messaging.acknowledge('inbox', message.providerMessageId, {
  seen: true,
  moveTo: 'Processed'
});
```

| Method                                                  | Description                                                                                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fetch(channel, query?)`                                | The messages, newest first: `from`, `to`, `subject`, `text`, `since`, `before`, `unseen`, `limit`, `cursor`                                                              |
| `get(channel, id)`                                      | One message by its `providerMessageId`, `MESSAGING_MESSAGE_NOT_FOUND` when it is gone                                                                                    |
| `attachment(channel, id, attachmentId)`                 | A file with its `content` (`Buffer`)                                                                                                                                     |
| `acknowledge(channel, id, { seen?, moveTo?, delete? })` | Marks, moves or deletes a message at its provider, or several with an array of IDs. Resolves the new IDs of the moved ones by their previous ID (`imap`), `{}` otherwise |
| `sync(channel?)`                                        | Reads the new messages now and hands them to the listeners (the inbox)                                                                                                   |
| `replay(messageId?)`                                    | Hands the failed deliveries out again (the inbox)                                                                                                                        |
| `idle()`                                                | Waits for the running handlers of the `direct` listeners, for a test                                                                                                     |
| `channels()`, `driver(channel)`                         | The names of the channels, and the driver of one for the calls the service does not wrap                                                                                 |

## Sending messages

`MessagingService` sends a message on any channel whose driver has the `send` capability, the same way whatever the
channel is:

```ts
import { inject } from '@appweaver/core';
import { MessagingService } from '@appweaver/messaging';

const messaging = inject(MessagingService);

// Queued: retried by the queue, sent by any instance
await messaging.send({
  channel: 'whatsapp',
  to: '+385911234567',
  text: 'Your order has shipped'
});

// Awaited: resolves with the answer of the provider, rejects once the retries are used up
const { providerMessageId } = await messaging.sendAndWait({
  channel: 'sms',
  to: user.phone,
  text: `Your code is ${code}`
});

// In bulk, also across channels: one call of the queue
await messaging.sendBulk(
  users.map((user) => ({
    channel: user.prefersWhatsApp ? 'whatsapp' : 'email',
    to: user.prefersWhatsApp ? user.phone : user.email,
    template: 'messages/order-shipped',
    data: { name: user.name },
    locale: user.locale
  }))
);

// In bulk and awaited: [{ success, result?, error? }], in the order of the messages
const outcomes = await messaging.sendBulkAndWait(messages);
```

| Method                           | Description                                                                                                          |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `send(message)`                  | Adds the message to the `messaging-send` queue, resolved when it is queued                                           |
| `sendBulk(messages)`             | Queues the messages at once. One that cannot be sent (an unknown channel, a missing template) is logged and left out |
| `sendAndWait(message)`           | Queues the message and waits for the answer of its provider, `{ providerMessageId?, status?, providerData? }`        |
| `sendBulkAndWait(messages)`      | Waits for all of them, each with its outcome                                                                         |
| `renderTemplateMessage(message)` | Renders the templates of a message without sending it                                                                |

| Field                        | Description                                                                                                                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `channel`                    | Required. The name of a channel of `messaging.channels`, or a built-in one (`email`, `sms`, `memory`)                                                                                                     |
| `to`                         | Required. An email address, a phone number, the ID of a user of a messenger, a Slack conversation. One with a line break is refused (`MESSAGING_MESSAGE_INVALID`), as is such a `from`                    |
| `text`                       | The text of the message                                                                                                                                                                                   |
| `from`                       | The sender. Default: the `address` of the channel, then the default of its driver                                                                                                                         |
| `subject`, `html`            | The subject and the HTML body, on a channel having them (an email)                                                                                                                                        |
| `media`                      | The files: `{ url }` for a messenger fetching them (MMS, WhatsApp), `{ content, filename, contentType }` (a `Buffer` or `base64`) for an email attachment or a file uploaded to Slack                     |
| `providerOptions`            | What only the driver knows, i.e. `{ contentSid, contentVariables }` of an approved WhatsApp template, or the `thread_ts` and `blocks` of a Slack message                                                  |
| `template`, `data`, `locale` | Instead of `text`: `<template>.txt` renders the text, and when they exist `<template>.html` the HTML body and `<template>.subject` the subject (needs a template engine, see [templates](./templates.md)) |

- **The queue**: the messages go through the `messaging-send` queue, with the attempts and the backoff of the
  `queue` config and `messaging.queueConcurrency` jobs at once. `sendAndWait` works across instances (the result
  comes back over the `PubSub`) and rejects with `QUEUE_JOB_TIMEOUT` after `queue.waitTimeout`. Without a queue
  provider (`queue.provider: none`) a message is sent before `send` returns, with no retry.
- **Checked before queueing**: an unknown channel (`MESSAGING_CHANNEL_UNKNOWN`), a channel that only receives
  (`MESSAGING_CAPABILITY_UNSUPPORTED`), a message without a recipient or a content, or one its channel cannot carry
  (`MESSAGING_MESSAGE_INVALID`: an email without a subject, a text message with files, a Twilio message without a
  sender, a Slack file by its URL) and a template that does not render fail the call. What the provider decides (`MESSAGING_SEND_FAILED`,
  `MESSAGING_CHANNEL_UNAVAILABLE`) fails the job: `sendAndWait` rejects with it, `send` logs it.
- **A record is stored** only of the messages of a channel with `storeSent`, see
  [the stored sent messages](#the-stored-sent-messages); otherwise keep the `providerMessageId` of `sendAndWait`
  when it is needed.

### The channels that send

| Channel                                                           | Sends                                  | Set up                                                            |
| ----------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------- |
| `email` (built in)                                                | Emails, through the `Mailer`           | Nothing: there with a mailer. `subject` is required               |
| `sms` (built in)                                                  | Text messages, through the `SmsSender` | Nothing: there with an SMS sender                                 |
| a channel of `driver: twilio`                                     | SMS, MMS, WhatsApp, Facebook Messenger | `address`: a number, `whatsapp:<number>` or `messenger:<page ID>` |
| a channel of `driver: slack`                                      | Slack messages, replies and files      | `token`: the bot token of the app                                 |
| a channel of a [custom driver](#other-messengers-a-custom-driver) | Any other messenger                    | A driver with the `send` capability                               |
| `memory` (built in, not in production)                            | Nothing: keeps the messages            | `memoryMailbox().sent()` in a test                                |

The built-in `email` and `sms` channels need no config. Configure a channel with one of those drivers for another
sender (`"newsletter": { "driver": "email", "address": "news@example.com" }`); a configured channel named `email` or
`sms` replaces the built-in one, so `"sms": { "driver": "twilio" }` both receives and sends text messages.

```json
{
  "messaging": {
    "channels": {
      "whatsapp": { "driver": "twilio", "address": "whatsapp:+14155238886" },
      "messenger": { "driver": "twilio", "address": "messenger:1234567890" }
    }
  }
}
```

An email of the `email` channel is sent like one of `EmailService` (the sender of the `mailer` config, the text
derived from the HTML body when missing), and `cc`, `bcc`, `replyTo` and the headers stay with `EmailService`. The
text of a template keeps its line breaks on every channel, where `SmsService` joins the lines of an SMS template
into one. A
channel of the `imap` driver only receives: answer its emails on the `email` channel.

## The stored inbox

With `@appweaver/data` and `messaging.inbox.enabled` (default `true`) the module adds three models, so run
`npx weaver generate` and a migration after enabling it. `false` gives them no tables.

| Model                    | Holds                                                                                                                                                                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `InboundMessage`         | A message a listener took, once per `channel` and `providerMessageId`: `fromAddress`, `fromName`, `recipients`, `subject`, `bodyText`, `bodyHtml`, `attachments`, `details`, `receivedAt`, `status` (`received`, `processed`, `failed`) |
| `InboundMessageDelivery` | The delivery of a message to a listener: `status` (`pending`, `processed`, `failed`), `attempts`, `lastError`                                                                                                                           |
| `MessageCursor`          | How far each channel was read: the `cursor` of its driver, of any length (the text type of the database)                                                                                                                                |

The module writes them; their policies deny every action, so no route exposes them. Read them in code with
`injectService('InboundMessage')`, or replace a policy and add routes for an admin view:

```ts
createPolicy(
  {
    modelName: 'InboundMessage',
    checkAccess: (user, _resource, action) => action === 'find' && isAdmin(user)
  },
  { override: true }
);
createRoutes({ modelName: 'InboundMessage', actions: ['find', 'query'] });
```

The processed messages are deleted after `messaging.inbox.retention` (`30d`, `0` keeps them) by the
`messagingRetention` job; the failed ones are kept.

## The stored sent messages

Nothing of a sent message is stored by default. Turn `messaging.sentHistory.enabled` on, which gives the `OutboundMessage`
model its table, and a channel with `storeSent` then keeps a record of every message sent on it. The built-in
`email` and `sms` channels take it in an entry of their own:

```json
{
  "messaging": {
    "channels": {
      "email": { "storeSent": true },
      "sms": {
        "storeSent": true,
        "sentHistoryRetention": "7d",
        "sentHistoryMaxMessages": 10000
      },
      "whatsapp": {
        "driver": "twilio",
        "address": "whatsapp:+14155238886",
        "storeSent": true
      }
    },
    "sentHistory": { "enabled": true, "retention": "30d", "maxMessages": 0 }
  }
}
```

With `@appweaver/data` and `messaging.sentHistory.enabled` (default `false`) the module adds the `OutboundMessage` model,
so run `npx weaver generate` and a migration after turning it on. A channel with `storeSent` while it is off fails the
startup with `CONFIGURATION_INVALID`.

| Column                                                          | Holds                                                                                                |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `channel`, `toAddress`, `fromAddress`                           | The channel, the recipient, and the sender the message named or the `address` of the channel, if any |
| `subject`, `bodyText`, `bodyHtml`                               | The content as it was sent, a template rendered, the bodies cut to `messaging.storedBodyMaxLength`   |
| `media`, `providerOptions`                                      | The files without their content (`url`, `filename`, `contentType`, `size`), the options              |
| `status`, `attempts`, `lastError`                               | `sent`, `failed`, or `retrying` between two attempts; the attempts so far; the last error            |
| `providerMessageId`, `providerStatus`, `providerData`, `sentAt` | What the provider answered, where its driver tells (Twilio does, the `email` and `sms` channels not) |

- The record is written **when the message is sent**, by the worker of the queue, with the outcome of its first
  attempt, and updated by the later ones: `sent` with the answer of the provider, `retrying` after a failed attempt
  that is tried again, `failed` after the last one. A message still waiting in the queue has no record yet. `sent`
  means the provider accepted the message, not that it was delivered.
- **Independent of a database transaction**: `send` writes nothing itself, so a message queued inside a transaction
  is stored like any other, also when the transaction rolls back, since the message goes out either way. Without a
  queue provider the record of a message sent inside a transaction is written once the transaction ended.
- **Storing never fails a send**: a record that cannot be written is logged as a warning and the message is sent
  without it.
- **A message opts in or out** with `store`, whatever its channel says, i.e. `store: false` for a one-time code or a
  reset link, which should not stay readable in the database:

  ```ts
  await messaging.send({
    channel: 'sms',
    to: phone,
    text: `Code: ${code}`,
    store: false
  });
  ```

- **Retention**: the `messagingSentHistoryRetention` job (`1h`) deletes the messages older than
  `messaging.sentHistory.retention` (`30d`, `0` keeps them) and, of every channel, the oldest ones over
  `messaging.sentHistory.maxMessages` (`0`: any number). A channel overrides both with `sentHistoryRetention` and
  `sentHistoryMaxMessages`. The messages of a channel removed from the config follow
  `messaging.sentHistory.retention` only.
- A record left `retrying` belongs to a job its queue lost, i.e. the `memory` queue of a process that stopped.
- Only what `MessagingService` sends is stored, not the emails of `EmailService` or the texts of `SmsService`.

The module writes the records; their policy denies every action. Read them in code with
`injectService('OutboundMessage')`, or replace the policy and add routes, like
[the models of the inbox](#the-stored-inbox).

## IMAP (`@appweaver/imap`)

Any IMAP server: Gmail, Microsoft 365, Fastmail, Proton Bridge, Dovecot. TLS on port `993` by default (`secure: false`
for STARTTLS on `143`).

- **Password**: an app password where the provider has them (Gmail and Microsoft accounts with two-factor sign-in).
- **OAuth2**: set `token` to an access token, or register the function returning a fresh one, called before every
  connection:

  ```ts
  import { setMessageChannelTokenProvider } from '@appweaver/messaging';

  setMessageChannelTokenProvider('inbox', () => googleTokens.accessToken());
  ```

- The ID of a message is `<uidValidity>:<uid>`, and `<uidValidity>:<uid>:<mailbox>` for an email in another mailbox
  than the one of the channel, which `get`, `attachment` and `acknowledge` then open. A mailbox that is created
  again makes the stored position meaningless, so the channel then continues from its newest email (logged as a
  warning).
- `afterReceive: move:<mailbox>` keeps the inbox clean and shows what was handled; `seen` marks it read. The mailbox
  is created when it does not exist, and `acknowledge` resolves the IDs the moved emails have in it (on a server with
  UIDPLUS, which every current one has; without it the moved emails keep their stored ID and are found in the new
  mailbox by a `fetch` only). A flag, move or delete the server refuses throws `MESSAGING_REQUEST_FAILED`.
- The emails of a read are fetched and parsed one at a time, so a batch never holds more than one raw email in
  memory.
- An email that cannot be parsed is left out with a warning, the ones after it still read.
- `parseEmail(source)` of the package parses a raw email (RFC 5322) the same way, for the emails of another source.

POP3 is not supported: it has no folders, flags or push, so use IMAP.

## Twilio (`@appweaver/twilio`)

Receives and sends the SMS, MMS, WhatsApp and Facebook Messenger messages of a Twilio sender, through the Twilio SDK.

1. Set the channel: `{ "driver": "twilio" }`, with `address` when the account has several numbers. The account is the
   one of `sms.twilio` unless the channel sets `username` (account SID) and `password` (auth token).
2. In the Twilio console, set the messaging webhook of the number (or of the messaging service) to
   `https://<your host>/messaging/webhooks/<channel>`, method `POST`.
3. Set `MESSAGING_WEBHOOKS_PUBLIC_URL` to that host when the application is behind a proxy: Twilio signs the URL it
   calls, and a request whose `X-Twilio-Signature` does not match is refused with `MESSAGING_WEBHOOK_INVALID`.

A WhatsApp or a Messenger message of a Twilio sender arrives the same, with `kind: 'whatsapp'` or `'messenger'`.
Media files are listed in `attachments` and read with `MessagingService.attachment`. Without a public URL (local
development), set `receive: 'poll'` to read the Messages resource instead: Twilio lists from the newest message on,
so a read takes the newest 10 000 of an account with more waiting (logged as a warning). Any number of messages
received in the same second is read once. The webhook answers with an
empty TwiML response; reply with `MessagingService.send` on the same channel.

**Sending**: the sender is the `from` of the message, the `address` of the channel, the messaging service
(`options.messagingServiceSid` of the channel, then `sms.twilio.messagingServiceSid`), then `sms.sender`. A channel
with both an `address` and its own `options.messagingServiceSid` sends from the address through that service. The
messenger is the prefix of the sender, which a recipient without one takes too:

```ts
// "whatsapp": { "driver": "twilio", "address": "whatsapp:+14155238886" }
await messaging.send({
  channel: 'whatsapp',
  to: '+385911234567',
  text: 'Your order has shipped'
});

// Outside of the 24 hours after the last message of the user, WhatsApp takes only an approved template
await messaging.send({
  channel: 'whatsapp',
  to: '+385911234567',
  providerOptions: {
    contentSid: 'HX...',
    contentVariables: { 1: 'Ana', 2: '1Z999' }
  }
});

// A file is fetched by Twilio from its public URL
await messaging.send({
  channel: 'whatsapp',
  to: '+385911234567',
  media: [{ url: 'https://example.com/invoice.pdf' }]
});
```

The `providerOptions` are the other parameters of the Messages resource (`statusCallback`, `contentSid`, ...). A
message Twilio rejects fails with `MESSAGING_SEND_FAILED` (the Twilio error code as `details.providerCode`, the
number masked in the message), and `401`, `403`, `429`, `5xx` and a failed request with
`MESSAGING_CHANNEL_UNAVAILABLE`.

## Slack (`@appweaver/slack`)

Receives and sends the messages of a Slack app on the Web API and the Events API of Slack, without another library.
It is a messaging driver: the messages, mentions, threads and files of the conversations the app is in, which covers
a bot that reads and answers. Slash commands, buttons, modals, Socket Mode and the installation in other workspaces
(OAuth) are not a part of it; use [Bolt](https://docs.slack.dev/tools/bolt-js/) beside it for those.

1. Create an app at <https://api.slack.com/apps>, with the bot token scopes `chat:write`, `app_mentions:read`,
   `channels:history`, `groups:history`, `im:history`, `mpim:history`, and `files:read`, `files:write` and `im:write`
   for the files. Install it to the workspace.
2. Set the channel: `{ "driver": "slack" }`, with the bot token as its `token` (`MESSAGING_CHANNELS_<NAME>_TOKEN`)
   and the signing secret of the app as its `webhookSecret` (`MESSAGING_CHANNELS_<NAME>_WEBHOOK_SECRET`).
3. Under **Event Subscriptions**, set the request URL to `https://<your host>/messaging/webhooks/<channel>` and
   subscribe to the bot events `message.channels`, `message.groups`, `message.im`, `message.mpim` and `app_mention`.
   Slack checks the URL at once, so the application runs with the channel configured before it is saved.
4. Invite the app to the channels it reads.

**Receiving**: every message of the conversations the app is in arrives with `kind: 'slack'`:

| Field                      | Holds                                                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| `providerMessageId`        | `<conversation>:<ts>`, so the two events of one mention and a retried event are one message   |
| `from.address`             | The ID of the user (`U...`), of the bot for a message of another app (`B...`)                 |
| `to[0].address`            | The ID of the conversation (`C...`, `G...`, `D...` of a direct message): where an answer goes |
| `threadId`                 | The `ts` of its thread, its own for a message starting one                                    |
| `text`                     | The text in the markup of Slack, a mention as `<@U0123456789>`                                |
| `attachments`              | Its files, read with `MessagingService.attachment` (needs `files:read`)                       |
| `providerData.mentioned`   | `true` for a message mentioning the app                                                       |
| `providerData.channelType` | `channel`, `group`, `im` or `mpim`, with `threadTs`, `subtype`, `botId` and `team`            |

- The messages of the app itself are never received, so a listener answering every message does not answer itself.
  The messages of other apps are; leave them out with `match: (message) => !message.providerData?.botId`.
- An edited or deleted message, a reaction and a member joining are not messages and are left out.
- A request Slack did not sign with the signing secret, or signed more than five minutes ago, is refused with
  `MESSAGING_WEBHOOK_INVALID`. Slack sends an event again when it is not answered in three seconds; the message is
  stored once.
- With an `address` (the ID of one conversation) the channel receives only that conversation, and its history is read
  on demand (`fetch`) and polled: set `receive: 'poll'` where Slack cannot reach the application, i.e. in local
  development. The history lists no replies of a thread, so those arrive by the webhook only, and a first read
  lists the newest 1000 messages of a conversation with more waiting (logged as a warning). `get` and `attachment`
  read any conversation by the ID of a message.

```ts
onMessage(
  {
    name: 'support-bot',
    channel: 'slack',
    filter: { match: (message) => message.providerData?.mentioned === true }
  },
  async (message) => {
    await inject(MessagingService).send({
      channel: 'slack',
      to: message.to[0].address,
      text: `On it, <@${message.from.address}>`,
      providerOptions: { thread_ts: message.threadId } // answers in the thread
    });
  }
);
```

**Sending**: `to` is the ID of a conversation, the name of a public channel (`#general`) or the ID of a user
(`U...`, a direct message of the app). The `providerOptions` are the other arguments of `chat.postMessage`:
`thread_ts`, `blocks`, `unfurl_links`, `reply_broadcast`. A message is sent as the app, so its `from`, `subject` and
`html` are left out.

```ts
await messaging.send({
  channel: 'slack',
  to: '#orders',
  text: 'Order *1042* was paid'
});

// Blocks, with the text as what a notification shows
await messaging.send({
  channel: 'slack',
  to: 'C0123456789',
  text: 'A new order',
  providerOptions: {
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: '*A new order*' } }
    ]
  }
});

// A file is uploaded by its content, the text being its comment
await messaging.send({
  channel: 'slack',
  to: 'C0123456789',
  text: 'The invoice',
  media: [{ content: pdf, filename: 'invoice.pdf' }]
});
```

- The result of a sent message has `providerMessageId: '<conversation>:<ts>'`, whose `ts` is the `thread_ts` of an
  answer to it. A message with files has none (Slack tells only the IDs of its files, as `providerData.files`), and
  takes the `thread_ts` of its `providerOptions` only. A file is shared by the ID of a conversation or of a user, not
  by the name of a channel, and one given by its `url` is refused (`MESSAGING_MESSAGE_INVALID`): put the link into
  the text.
- A message Slack rejects fails with `MESSAGING_SEND_FAILED`, its error as `details.providerCode`
  (`channel_not_found`, `not_in_channel`). A rate limit, a `5xx`, a failed request and a refused token or scope
  (`invalid_auth`, `missing_scope`) fail with `MESSAGING_CHANNEL_UNAVAILABLE`.
- A token that rotates is given by `setMessageChannelTokenProvider('<channel>', () => token)`, and
  `options.apiUrl` is the base URL of the Web API, for a mock server.
- The health check of the channel (`messaging.healthCheckChannels`) calls `auth.test` with its token.

## Other messengers: a custom driver

A driver is a class extending `MessageChannel` of `@appweaver/common`, declaring what it can do and implementing
only that. Register it by name and use the name as the `driver` of a channel:

```ts
import {
  InboundMessage,
  MessageChannel,
  MessageSendResult,
  MessageWebhookRequest,
  MessageWebhookResult,
  MessagingError,
  OutboundMessage,
  ErrorCode
} from '@appweaver/common';
import { registerMessageChannel } from '@appweaver/messaging';

export class MessengerChannel extends MessageChannel {
  readonly capabilities = ['webhook', 'send'] as const;

  async checkHealth() {
    return { success: true };
  }

  async send(message: OutboundMessage): Promise<MessageSendResult> {
    const response = await fetch(
      `https://graph.facebook.com/v21.0/${this.config.address}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          recipient: { id: message.to },
          messaging_type: 'RESPONSE',
          message: { text: message.text }
        }),
        signal: AbortSignal.timeout(this.config.timeout)
      }
    );
    const body = await response.json();
    if (!response.ok) {
      throw new MessagingError(
        ErrorCode.MessagingSendFailed,
        `Messenger rejected the message: ${body.error?.message}`,
        {
          channel: this.config.name,
          driver: this.config.driver,
          providerCode: body.error?.code
        }
      );
    }
    return { providerMessageId: body.message_id, status: 'sent' };
  }

  async handleWebhook(
    request: MessageWebhookRequest
  ): Promise<MessageWebhookResult> {
    // The verification request of the platform
    if (request.method === 'GET') {
      return {
        messages: [],
        response: { status: 200, body: request.query['hub.challenge'] ?? '' }
      };
    }
    if (
      !validSignature(
        request.body,
        request.headers['x-hub-signature-256'],
        this.config.webhookSecret
      )
    ) {
      throw new MessagingError(
        ErrorCode.MessagingWebhookInvalid,
        'Invalid signature',
        {
          channel: this.config.name,
          reason: 'signature'
        }
      );
    }
    const messages: InboundMessage[] = parseEvents(request.body).map(
      (event) => ({
        channel: this.config.name,
        kind: 'messenger',
        providerMessageId: event.message.mid,
        from: { address: event.sender.id },
        to: [{ address: event.recipient.id }],
        receivedAt: new Date(event.timestamp),
        text: event.message.text
      })
    );
    return { messages };
  }
}

registerMessageChannel('messenger', MessengerChannel);
```

| Capability    | Methods                                            | For                                                                                                                             |
| ------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `webhook`     | `handleWebhook(request)`                           | A platform posting the messages (WhatsApp Cloud API, Messenger, Telegram, Viber)                                                |
| `poll`        | `pull(cursor, { limit, start })`                   | An API listing the messages after a position                                                                                    |
| `watch`       | `watch(onChange)`, with `poll`                     | A connection telling of new messages                                                                                            |
| `fetch`       | `list(query)`, `get(id)`, `attachment(id, fileId)` | Reading on demand                                                                                                               |
| `acknowledge` | `acknowledge(ids, { seen, moveTo, delete })`       | Marking messages at the provider, in as few calls as it takes. It may return the new IDs of moved messages by their previous ID |
| `send`        | `send(message)`, `validate(message)`               | Sending a message, answering `{ providerMessageId?, status? }`                                                                  |

`request.body` is the raw body (`Buffer`), as the signature of a platform is computed over its bytes, and
`this.config.webhookUrl` the public URL of the webhook. `send` receives the message as it was queued (a file content
as `base64`), throws `MESSAGING_SEND_FAILED` for a message the provider rejects and `MESSAGING_CHANNEL_UNAVAILABLE`
when it cannot be reached, and never puts the content of a message into an error. `validate` is optional: it throws
`this.invalid(reason, text)` (`MESSAGING_MESSAGE_INVALID`) for a message the channel can never carry, which then
fails the caller before it is queued instead of every attempt of its job. The service queues, retries,
renders the templates and traces, so a driver only calls its provider. A published driver is a module providing the contract
(`providers: [{ contract: MessageChannel, name: 'messenger', load: () => import('./messenger-channel') }]`, the
driver class being the first export of that file), tested with `testMessageChannelContract` of `@appweaver/testing`.

## Testing

Outside of production every application has the `memory` channel, with every capability. A project scaffolded with
the `messaging` module sets `messaging.receiveEnabled: false` in the `test` environment, so nothing is received
unless a test reads it:

```ts
import { inject } from '@appweaver/core';
import { memoryMailbox, MessagingService } from '@appweaver/messaging';

test('stores the shipment of an order email', async () => {
  memoryMailbox().deliver({
    from: 'ship-confirm@amazon.com',
    subject: 'Your order has shipped',
    text: 'Tracking ID: 1Z999'
  });

  const messaging = inject(MessagingService);
  await messaging.sync('memory');
  await messaging.idle(); // the handlers of the direct listeners

  expect(
    await orderService.findOne({ where: { trackingNumber: '1Z999' } })
  ).toBeDefined();
});
```

A listener without a `channel` listens on the `memory` channel too, and a memory channel is read from its beginning.
`sync` returns once the messages are stored and handed out, and `idle` once the `direct` handlers ran: a `queue`
listener runs when its job does, so set `messaging.inbox.delivery: 'direct'` in the `test` environment (or `delivery:
'direct'` on the listener) to wait for it. `memoryMailbox('name')` is the mailbox of another channel with `driver:
'memory'`, `mailbox.reset()` empties one, and `mailbox.failure = new Error(...)` fails the next call of its driver.

A sent message of the `memory` channel goes nowhere and is kept, so a test checks what the application sent:

```ts
await inject(MessagingService).sendAndWait({
  channel: 'memory',
  to: '+385911234567',
  text: 'Hi'
});

expect(memoryMailbox().sent()).toEqual([
  expect.objectContaining({ to: '+385911234567', text: 'Hi' })
]);
```

Point a channel at it in the `test` environment (`"whatsapp": { "driver": "memory" }`, then
`memoryMailbox('whatsapp').sent()`); `send` alone resolves when the message is queued, so a test awaits
`sendAndWait` or the queue.

## Errors

Every error is a `MessagingError` (`@appweaver/common`), see [errors](./errors.md):

| Code                               | Status | When                                                                                                    | `details`                            |
| ---------------------------------- | ------ | ------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `MESSAGING_CHANNEL_UNKNOWN`        | 500    | A channel that is not configured                                                                        | `channel`                            |
| `MESSAGING_CAPABILITY_UNSUPPORTED` | 501    | A call the driver of the channel cannot do                                                              | `channel`, `capability`              |
| `MESSAGING_CHANNEL_UNAVAILABLE`    | 503    | The provider cannot be reached, or refuses the account                                                  | `channel`, `driver`, `providerCode?` |
| `MESSAGING_REQUEST_FAILED`         | 502    | The provider refused a request, i.e. a mailbox that does not exist                                      | `channel`, `driver`, `providerCode?` |
| `MESSAGING_WEBHOOK_INVALID`        | 400    | A webhook request with an invalid signature or body                                                     | `channel`, `reason`                  |
| `MESSAGING_MESSAGE_NOT_FOUND`      | 404    | A message or a file the provider no longer has                                                          | `id`, `channel?`                     |
| `MESSAGING_MESSAGE_INVALID`        | 400    | A message to send without a recipient, a content, or what its channel needs (the `subject` of an email) | `channel`, `reason`                  |
| `MESSAGING_SEND_FAILED`            | 502    | The provider rejected a message to send, i.e. an unknown recipient                                      | `channel`, `driver`, `providerCode?` |

A channel without its driver, a channel name longer than 64 characters, an invalid `afterReceive`, a listener on a
channel that is not configured, or a listener without the stored inbox fails the startup with
`CONFIGURATION_INVALID`, listing every such entry.

## Health, telemetry and maintenance

- **Health**: the `messaging` check connects to the channels of `messaging.healthCheckChannels` (none by default,
  since a mailbox being down should rarely take the application out of rotation).
- **Telemetry** (`telemetry.instrumentations.messaging`): a client span per call of a provider (`messaging pull`,
  `messaging send`), a consumer span per handled message (`messaging process`), and the
  `appweaver.messaging.messages`, `.deliveries`, `.sent` and `.call.duration` metrics, see
  [telemetry](./telemetry.md).
- **Maintenance jobs**: `messagingPoll` and `messagingRedeliver` (every `messaging.pollingInterval`),
  `messagingRetention` and `messagingSentHistoryRetention` (`1h`).
- **Stopping**: a stopping instance starts no read, closes its watched channels at once and waits for the handlers
  running in it. A provider that went silent does not hold it: a watched channel that is not closed and a read that
  has not ended after 5 seconds are left (logged as a warning), their messages read again by the next start.
- **Audit**: the webhook routes are not recorded in the audit log.
- **Logger**: `messaging`.
