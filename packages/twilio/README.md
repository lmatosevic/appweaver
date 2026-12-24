<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The Twilio SMS driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/twilio" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/twilio.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/twilio.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/twilio" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/twilio.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/twilio.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/twilio` holds the [Twilio](https://www.twilio.com) drivers of
[Appweaver](https://github.com/lmatosevic/appweaver), on the official Twilio SDK. It is a module enabled by
installing it, which provides:

- the `twilio` `SmsSender` provider: it sends the SMS codes of the two-factor authentication and the phone
  verification, and any message of `SmsService`. With `auto`, the default of the `sms.provider` config key, it is
  selected whenever the module is installed; without an SMS sender the SMS 2FA and the phone verification are
  unavailable.
- the `twilio` `MessageChannel` provider of `@appweaver/messaging`: it receives the SMS, MMS, WhatsApp and Facebook
  Messenger messages of a Twilio sender by its webhook, the signature of every request checked, or by reading the
  Messages resource, and sends them.

## Installation

```sh
npm install @appweaver/twilio
```

or `weaver module add sms` in a project created with `@appweaver/create`, which also selects the `json` sender in the
`dev` and `test` environments, writing the messages into the log instead of sending them.

## Configuration

```json
{
  "config": {
    "sms": {
      "sender": "+15005550006",
      "twilio": { "accountSid": "ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX" }
    }
  }
}
```

Keep the auth token in the gitignored `.env` as `SMS_TWILIO_AUTH_TOKEN`. Each key is also an environment variable
(`SMS_SENDER`, `SMS_TWILIO_ACCOUNT_SID`). The messages are sent from the `sms.sender` number, or from the messaging
service of `sms.twilio.messagingServiceSid` (`SMS_TWILIO_MESSAGING_SERVICE_SID`) when set.

## Usage

`SmsService` of `@appweaver/core` sends the messages through the queue, so a failed send is retried:

```ts
import { inject, SmsService } from '@appweaver/core';

const smsService = inject(SmsService);

await smsService.sendSms({
  to: '+385911234567',
  text: 'Your order has shipped.'
});

// Rendered from templates/sms/order-shipped.txt.hbs, with @appweaver/handlebars,
// and waiting for Twilio, i.e. to answer a request with a rejected number
await smsService.sendSmsAndWait({
  to: user.phone,
  template: 'sms/order-shipped',
  data: { orderId: order.id },
  locale: 'de'
});
```

A number Twilio rejects fails with `SMS_SEND_FAILED`, the number masked in its message, and the health check of the
sender reads the status page of Twilio.

## Receiving messages

With `@appweaver/messaging`, a channel with the `twilio` driver receives the messages sent to a number:

```json
{
  "config": {
    "messaging": {
      "channels": { "sms": { "driver": "twilio", "address": "+15005550006" } }
    }
  }
}
```

Set the messaging webhook of the number in the Twilio console to `https://<host>/messaging/webhooks/sms` (`POST`),
and `MESSAGING_WEBHOOKS_PUBLIC_URL` to that host behind a proxy, since Twilio signs the URL it calls. The channel
uses the account of `sms.twilio` unless it sets a `username` (account SID) and `password` (auth token) of its own.

```ts
import { onMessage } from '@appweaver/messaging';

onMessage(
  { name: 'stop-requests', channel: 'sms', filter: { text: /^stop$/i } },
  async (message) => subscribers.unsubscribe(message.from.address)
);
```

A message of a WhatsApp sender arrives with `kind: 'whatsapp'`, and the media files of a message are its
`attachments`. Without a public URL set `"receive": "poll"` on the channel.

## Sending WhatsApp and Messenger messages

The same channel sends, the messenger being the prefix of its `address`:

```json
{
  "config": {
    "messaging": {
      "channels": {
        "whatsapp": { "driver": "twilio", "address": "whatsapp:+14155238886" },
        "messenger": { "driver": "twilio", "address": "messenger:1234567890" }
      }
    }
  }
}
```

```ts
import { inject } from '@appweaver/core';
import { MessagingService } from '@appweaver/messaging';

const messaging = inject(MessagingService);

await messaging.send({
  channel: 'whatsapp',
  to: '+385911234567',
  text: 'Your order has shipped',
  media: [{ url: 'https://example.com/label.pdf' }]
});

// An approved template, for a message outside of the 24 hours after the last one of the user
const { providerMessageId } = await messaging.sendAndWait({
  channel: 'whatsapp',
  to: '+385911234567',
  providerOptions: { contentSid: 'HX...', contentVariables: { 1: 'Ana' } }
});
```

`send` goes through the queue, `sendAndWait` resolves with the SID and the status of the message, and `sendBulk`
queues many at once. A message Twilio rejects fails with `MESSAGING_SEND_FAILED`, the number masked in its message.
See the [messaging reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/messaging.md).

## Documentation

- [SMS reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/sms.md) – `SmsService`, the templates, the account messages and a driver of another provider
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
