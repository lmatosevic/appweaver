# Messaging (received messages)

`@appweaver/messaging` receives the messages sent **to** the application: the emails of a mailbox, the text messages
of a phone number, the messages of a messenger account. It reads them on demand through `MessagingService`, and hands
the new ones to the listeners of `onMessage` as they arrive, through the queue or directly. Sending stays with
`EmailService` ([mailer](./mailer.md)) and `SmsService` ([sms](./sms.md)).

| Package                | Holds                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `@appweaver/messaging` | `MessagingService`, `onMessage`, the stored inbox, the webhooks, the built-in `memory` driver |
| `@appweaver/imap`      | The `imap` driver: a mailbox of an email account over IMAP (ImapFlow), with IDLE              |
| `@appweaver/twilio`    | The `twilio` driver: the SMS and WhatsApp messages of a Twilio number (and the SMS sender)    |

```sh
npx weaver module add messaging        # @appweaver/messaging and @appweaver/imap
npm install @appweaver/twilio          # the Twilio channel, already there with the sms module
```

The module needs no other module. With `@appweaver/data` the messages of the listeners are stored and handed out
(the **inbox**), with `@appweaver/web` a provider posts its messages to a webhook. Without `@appweaver/data` only the
reading on demand works, and a registered listener fails the startup.

## Channels

A channel is one place the messages arrive at, configured by name in `messaging.channels` and read by its `driver`.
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
`MESSAGING_CHANNELS_INBOX_PASSWORD`. The name of a channel is stored with every message, so it is never renamed once
it was used.

| Property                 | Default                 | Description                                                                                              |
| ------------------------ | ----------------------- | -------------------------------------------------------------------------------------------------------- |
| `driver`                 | the name of the channel | `imap`, `twilio`, `memory`, or the name of a custom driver                                               |
| `host`, `port`, `secure` | TLS on `993`            | The server of the account (`imap`)                                                                       |
| `username`, `password`   | -                       | The account. For `twilio` the account SID and the auth token, `sms.twilio.*` by default                  |
| `token`                  | -                       | An access token instead of the password, where the provider asks for OAuth2                              |
| `webhookSecret`          | -                       | What the webhook of the channel is signed with, when it is not the password (`twilio`: the auth token)   |
| `address`                | -                       | The address or number the channel receives on, i.e. one Twilio number of an account with several         |
| `mailbox`                | `INBOX`                 | The mailbox (folder) read (`imap`)                                                                       |
| `receive`                | `auto`                  | How new messages arrive: `watch`, `poll`, `webhook`, `none`, or `auto` for the fastest way of the driver |
| `startFrom`              | `now`                   | Where a channel read for the first time starts: `now`, `unseen`, `beginning` (the default of `memory`)   |
| `afterReceive`           | `none`                  | What is done at the provider with a stored message: `seen`, `delete`, `move:<mailbox>`                   |
| `timeout`                | `messaging.timeout`     | The timeout of a connection or a request                                                                 |
| `options`                | `{}`                    | Options of the driver, i.e. `{ "tlsRejectUnauthorized": false }` for a test server                       |

`startFrom: now` (the default) never handles the messages that were already there, so adding a listener to a
mailbox with years of emails handles only the new ones. Only the messages a listener takes are stored and
acknowledged with `afterReceive`; the rest of the mailbox is left untouched.

### Capabilities and how a channel receives

| Driver   | `fetch` | `poll` | `watch`    | `webhook` | `acknowledge` | `receive: auto` |
| -------- | ------- | ------ | ---------- | --------- | ------------- | --------------- |
| `imap`   | yes     | yes    | yes (IDLE) | no        | yes           | `watch`         |
| `twilio` | yes     | yes    | no         | yes       | no            | `webhook`       |
| `memory` | yes     | yes    | yes        | yes       | yes           | `watch`         |

- **watch**: the driver keeps a connection telling of a new message at once (IMAP IDLE), reconnecting by itself. The
  channel is also read every `messaging.pollingInterval`, in case the connection missed one.
- **poll**: the channel is read every `messaging.pollingInterval` (`1m`) by the `messagingPoll` maintenance job.
- **webhook**: the provider posts to `<publicUrl>/messaging/webhooks/<channel>` (needs `@appweaver/web`), the
  signature of every request checked by the driver. `messaging.webhooks.publicUrl` (default `APP_HOSTNAME`) is the
  URL the provider signs, so set it behind a proxy.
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

| Option                 | Description                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| `name`                 | Required and unique. Stored with every delivery, so it is not renamed while deliveries are pending   |
| `channel`              | A channel or a list of them, every channel without it                                                |
| `filter`               | The rules below, every given rule having to match                                                    |
| `delivery`             | `queue`, `direct` or `auto` (default `messaging.inbox.delivery`)                                           |
| `queue`, `concurrency` | A queue of its own instead of the shared `messaging` queue, and the jobs of it a worker runs at once |
| `attempts`             | The attempts before the delivery is failed (default `messaging.inbox.maxAttempts`, `5`)                    |

| Filter rule         | Matches                                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `kind`              | `email`, `sms`, `whatsapp`, or the kind of a custom driver                                                                          |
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

Either way the message is stored first, and a delivery is retried until its handler returns: a failing or
interrupted one is handed out again by the `messagingRedeliver` job, and after its `attempts` the delivery is marked
as `failed` (logged as an error). **A handler is idempotent**: it may run more than once for a message, i.e. after a process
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
  kind: string; // 'email' | 'sms' | 'whatsapp' | ...
  providerMessageId: string; // unique within its channel
  from: { address: string; name?: string };
  to: { address: string; name?: string }[];
  receivedAt: Date;
  threadId?: string; // the first email of the conversation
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

The bodies are stored up to `messaging.storedBodyMaxLength` (`1000000` characters) each. The files are stored as their description only;
their content is read from the provider when asked for:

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

| Method                                                  | Description                                                                                                 |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `fetch(channel, query?)`                                | The messages, newest first: `from`, `to`, `subject`, `text`, `since`, `before`, `unseen`, `limit`, `cursor` |
| `get(channel, id)`                                      | One message by its `providerMessageId`, `MESSAGING_MESSAGE_NOT_FOUND` when it is gone                       |
| `attachment(channel, id, attachmentId)`                 | A file with its `content` (`Buffer`)                                                                        |
| `acknowledge(channel, id, { seen?, moveTo?, delete? })` | Marks, moves or deletes a message at its provider, or several with an array of IDs                          |
| `sync(channel?)`                                        | Reads the new messages now and hands them to the listeners (the inbox)                                      |
| `replay(messageId?)`                                    | Hands the failed deliveries out again (the inbox)                                                           |
| `idle()`                                                | Waits for the running handlers of the `direct` listeners, for a test                                        |
| `channels()`, `driver(channel)`                         | The names of the channels, and the driver of one for the calls the service does not wrap                    |

## The stored inbox

With `@appweaver/data` and `messaging.inbox.enabled` (default `true`) the module adds three models, so run
`npx weaver generate` and a migration after enabling it. `false` gives them no tables.

| Model                    | Holds                                                                                                                                                                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `InboundMessage`         | A message a listener took, once per `channel` and `providerMessageId`: `fromAddress`, `fromName`, `recipients`, `subject`, `bodyText`, `bodyHtml`, `attachments`, `details`, `receivedAt`, `status` (`received`, `processed`, `failed`) |
| `InboundMessageDelivery` | The delivery of a message to a listener: `status` (`pending`, `processed`, `failed`), `attempts`, `lastError`                                                                                                                           |
| `MessageCursor`          | How far each channel was read                                                                                                                                                                                                           |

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

- The ID of a message is `<uidValidity>:<uid>`. A mailbox that is created again makes the stored position
  meaningless, so the channel then continues from its newest email (logged as a warning).
- `afterReceive: move:<mailbox>` keeps the inbox clean and shows what was handled; `seen` marks it read.
- An email that cannot be parsed is left out with a warning, the ones after it still read.
- `parseEmail(source)` of the package parses a raw email (RFC 5322) the same way, for the emails of another source.

POP3 is not supported: it has no folders, flags or push, so use IMAP.

## Twilio (`@appweaver/twilio`)

Receives the SMS, MMS and WhatsApp messages of a Twilio number, through the Twilio SDK.

1. Set the channel: `{ "driver": "twilio" }`, with `address` when the account has several numbers. The account is the
   one of `sms.twilio` unless the channel sets `username` (account SID) and `password` (auth token).
2. In the Twilio console, set the messaging webhook of the number (or of the messaging service) to
   `https://<your host>/messaging/webhooks/<channel>`, method `POST`.
3. Set `MESSAGING_WEBHOOKS_PUBLIC_URL` to that host when the application is behind a proxy: Twilio signs the URL it
   calls, and a request whose `X-Twilio-Signature` does not match is refused with `MESSAGING_WEBHOOK_INVALID`.

A WhatsApp message of a Twilio sender arrives the same, with `kind: 'whatsapp'`. Media files are listed in
`attachments` and read with `MessagingService.attachment`. Without a public URL (local development), set
`receive: 'poll'` to read the Messages resource instead: Twilio lists from the newest message on, so a read takes
the newest 10 000 of an account with more waiting (logged as a warning). The webhook answers with an empty TwiML
response; reply with `SmsService`.

## Other messengers: a custom driver

A driver is a class extending `MessageChannel` of `@appweaver/common`, declaring what it can do and implementing
only that. Register it by name and use the name as the `driver` of a channel:

```ts
import {
  InboundMessage,
  MessageChannel,
  MessageWebhookRequest,
  MessageWebhookResult,
  MessagingError,
  ErrorCode
} from '@appweaver/common';
import { registerMessageChannel } from '@appweaver/messaging';

export class MessengerChannel extends MessageChannel {
  readonly capabilities = ['webhook'] as const;

  async checkHealth() {
    return { success: true };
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

| Capability    | Methods                                            | For                                                                              |
| ------------- | -------------------------------------------------- | -------------------------------------------------------------------------------- |
| `webhook`     | `handleWebhook(request)`                           | A platform posting the messages (WhatsApp Cloud API, Messenger, Telegram, Viber) |
| `poll`        | `pull(cursor, { limit, start })`                   | An API listing the messages after a position                                     |
| `watch`       | `watch(onChange)`, with `poll`                     | A connection telling of new messages                                             |
| `fetch`       | `list(query)`, `get(id)`, `attachment(id, fileId)` | Reading on demand                                                                |
| `acknowledge` | `acknowledge(ids, { seen, moveTo, delete })`       | Marking messages at the provider, in as few calls as it takes                    |

`request.body` is the raw body (`Buffer`), as the signature of a platform is computed over its bytes, and
`this.config.webhookUrl` the public URL of the webhook. A published driver is a module providing the contract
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
listener runs when its job does, so set `messaging.inbox.delivery: 'direct'` in the `test` environment (or
`delivery: 'direct'` on the listener) to wait for it. `memoryMailbox('name')` is the mailbox of another channel with `driver: 'memory'`,
`mailbox.reset()` empties one, and `mailbox.failure = new Error(...)` fails the next call of its driver.

## Errors

Every error is a `MessagingError` (`@appweaver/common`), see [errors](./errors.md):

| Code                               | Status | When                                                               | `details`                            |
| ---------------------------------- | ------ | ------------------------------------------------------------------ | ------------------------------------ |
| `MESSAGING_CHANNEL_UNKNOWN`        | 500    | A channel that is not configured                                   | `channel`                            |
| `MESSAGING_CAPABILITY_UNSUPPORTED` | 501    | A call the driver of the channel cannot do                         | `channel`, `capability`              |
| `MESSAGING_CHANNEL_UNAVAILABLE`    | 503    | The provider cannot be reached, or refuses the account             | `channel`, `driver`, `providerCode?` |
| `MESSAGING_REQUEST_FAILED`         | 502    | The provider refused a request, i.e. a mailbox that does not exist | `channel`, `driver`, `providerCode?` |
| `MESSAGING_WEBHOOK_INVALID`        | 400    | A webhook request with an invalid signature or body                | `channel`, `reason`                  |
| `MESSAGING_MESSAGE_NOT_FOUND`      | 404    | A message or a file the provider no longer has                     | `id`, `channel?`                     |

A channel without its driver, an invalid `afterReceive`, a listener on a channel that is not configured, or a
listener without the stored inbox fails the startup with `CONFIGURATION_INVALID`, listing every such entry.

## Health, telemetry and maintenance

- **Health**: the `messaging` check connects to the channels of `messaging.healthCheckChannels` (none by default,
  since a mailbox being down should rarely take the application out of rotation).
- **Telemetry** (`telemetry.instrumentations.messaging`): a client span per call of a provider (`messaging pull`), a
  consumer span per handled message (`messaging process`), and the `appweaver.messaging.messages`, `.deliveries` and
  `.call.duration` metrics, see [telemetry](./telemetry.md).
- **Maintenance jobs**: `messagingPoll` and `messagingRedeliver` (every `messaging.pollingInterval`), and
  `messagingRetention` (`1h`).
- **Audit**: the webhook routes are not recorded in the audit log.
- **Logger**: `messaging`.
