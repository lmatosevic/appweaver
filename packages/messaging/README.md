<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The received and sent messages of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/messaging" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/messaging.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/messaging.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/messaging" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/messaging.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/messaging.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/messaging` is the module of [Appweaver](https://github.com/lmatosevic/appweaver) receiving the messages
sent to an application and sending on any channel through one interface, enabled by installing it:

- the emails of a mailbox (`@appweaver/imap`), the SMS and WhatsApp messages of a Twilio number (`@appweaver/twilio`),
  the conversations of a Slack app (`@appweaver/slack`), and any other messenger by a driver of your own, several channels at once
- `MessagingService` reading a channel on demand: the messages by sender, subject, text and time, one message, its
  files, and marking, moving or deleting it at its provider
- `onMessage` listeners with rules (sender, recipient, subject, text, files), handed every new message that passes
  them at least once, also after a restart
- the handler of a listener run by a job of the queue, on any instance and retried with a growing delay, or directly
  in the instance that received the message, chosen per listener
- new messages by a connection kept open (IMAP IDLE), by polling, or by the webhook of a provider with its signature
  checked, with several instances never storing a message twice
- only the messages a listener takes stored, and only those marked at the provider (`afterReceive`)
- `send`, `sendBulk`, `sendAndWait` and `sendBulkAndWait` sending a message on any channel through the queue:
  WhatsApp and Facebook Messenger (`@appweaver/twilio`), Slack (`@appweaver/slack`), or a driver of your own, and
  emails and text messages on the built-in `email` and `sms` channels, with templates
- the sent messages of a channel stored on request (`storeSent`), with what the provider answered, kept for the time
  and up to the number of the config
- the built-in `memory` channel for the tests, a health check, and traces and metrics of every call

`EmailService` and `SmsService` of `@appweaver/core` stay as they are.

## Installation

```sh
npm install @appweaver/messaging @appweaver/imap
```

or `weaver module add messaging` in a project created with `@appweaver/create`. The listeners need `@appweaver/data`
(their messages are stored in three models, and the stored sent messages in a fourth with `messaging.sentHistory.enabled`,
so run `weaver generate` and a migration), the webhooks `@appweaver/web`.

## Configuration

```json
{
  "config": {
    "messaging": {
      "channels": {
        "inbox": {
          "driver": "imap",
          "host": "imap.example.com",
          "username": "me@example.com",
          "afterReceive": "move:Processed"
        }
      }
    }
  }
}
```

Keep the password in the gitignored `.env` as `MESSAGING_CHANNELS_INBOX_PASSWORD`. Every property of a channel is
also an environment variable (`MESSAGING_CHANNELS_INBOX_HOST`). A channel starts at the messages arriving from now
on (`startFrom`), so the ones already in a mailbox are left alone.

## Usage

A listener handles the messages matching its rules as they arrive:

```ts
import { onMessage } from '@appweaver/messaging';

onMessage(
  {
    name: 'amazon-shipped',
    channel: 'inbox',
    filter: { from: 'amazon.com', subject: 'has shipped' }
  },
  async (message) => {
    const [, trackingNumber] =
      /Tracking (?:ID|number):\s*(\S+)/i.exec(message.text ?? '') ?? [];
    await shipmentService.create({
      data: {
        externalId: message.providerMessageId,
        trackingNumber,
        shippedAt: message.receivedAt
      }
    });
  }
);
```

A handler may run more than once for a message (a failed one is handed out again, five times by default), so it
writes by a unique key. Set `delivery: 'direct'` for a quick handler of a few messages, `'queue'` (the default with
a queue) for many of them or a slow one, with a `queue` and `concurrency` of its own when needed.

Reading on demand needs no listener and stores nothing:

```ts
import { inject } from '@appweaver/core';
import { MessagingService } from '@appweaver/messaging';

const messaging = inject(MessagingService);

const { items } = await messaging.fetch('inbox', {
  from: 'amazon.com',
  since: new Date('2026-01-01'),
  limit: 20
});
const file = await messaging.attachment(
  'inbox',
  items[0].providerMessageId,
  items[0].attachments![0].id
);
await messaging.acknowledge('inbox', items[0].providerMessageId, {
  seen: true
});
```

Sending is the same on every channel, through the queue:

```ts
// WhatsApp, on a channel of the twilio driver with the address "whatsapp:+14155238886"
await messaging.send({
  channel: 'whatsapp',
  to: '+385911234567',
  text: 'Your order has shipped'
});

// An email and a text message, on the built-in channels of the mailer and the SMS sender
const { providerMessageId } = await messaging.sendAndWait({
  channel: 'sms',
  to: '+385911234567',
  text: 'Your code is 123456'
});
await messaging.sendBulk([
  { channel: 'email', to: 'ana@example.com', template: 'emails/shipped' },
  { channel: 'whatsapp', to: '+385911234567', template: 'messages/shipped' }
]);
```

`send` queues the message (retried by the queue), `sendAndWait` resolves with the answer of the provider, and
`sendBulk` and `sendBulkAndWait` take many messages at once, of several channels. With `messaging.sentHistory.enabled`, a channel with `"storeSent": true`
keeps an `OutboundMessage` record of every message it sends (`sent`, `failed` or `retrying`, with what its provider
answered), deleted after `messaging.sentHistory.retention` or over `messaging.sentHistory.maxMessages`.

A driver of another messenger extends `MessageChannel` of `@appweaver/common`, declares its capabilities (`fetch`,
`poll`, `watch`, `webhook`, `acknowledge`, `send`) and is registered with `registerMessageChannel('name', Driver)`, or
published as a module providing the contract.

In a test, `memoryMailbox().deliver({ from, subject, text })` puts a message into the `memory` channel and
`MessagingService.sync('memory')` hands it to the listeners.

## Documentation

- [Messaging reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/messaging.md) – the channels, the listeners, the stored inbox, the drivers and a custom driver in full
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
