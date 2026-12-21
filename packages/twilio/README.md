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

`@appweaver/twilio` is the [Twilio](https://www.twilio.com) SMS sender of
[Appweaver](https://github.com/lmatosevic/appweaver): it sends the SMS codes of the two-factor authentication and the
phone verification, and any message of `SmsService`, with the Messages resource of the Twilio REST API, without a
dependency on the Twilio SDK. It is a module enabled by installing it, which provides the `twilio` `SmsSender`
provider. With `auto`, the default of the `sms.provider` config key, it is selected whenever the module is installed;
without an SMS sender the SMS 2FA and the phone verification are unavailable.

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

## Documentation

- [SMS reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/sms.md) – `SmsService`, the templates, the account messages and a driver of another provider
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
