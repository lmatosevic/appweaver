<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The Nodemailer driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/nodemailer" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/nodemailer.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/nodemailer.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/nodemailer" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/nodemailer.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/nodemailer.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/nodemailer` is the SMTP mailer of [Appweaver](https://github.com/lmatosevic/appweaver): it sends the
emails of the application over SMTP with [Nodemailer](https://nodemailer.com), the account emails included (email
verification, password reset, the email 2FA codes). It is a module enabled by installing it, which provides the `smtp`
`Mailer` provider. With `auto`, the default of the `mailer.provider` config key, it is selected whenever the module is
installed; without a mailer the email features are unavailable.

## Installation

```sh
npm install @appweaver/nodemailer
```

or `weaver module add mailer` in a project created with `@appweaver/create`, which also selects the `json` mailer in
the `dev` and `test` environments, writing the emails into the log instead of sending them.

## Configuration

```json
{
  "config": {
    "mailer": {
      "senderName": "My App",
      "senderAddress": "no-reply@myapp.com",
      "smtp": {
        "host": "smtp.mailgun.org",
        "port": 587,
        "user": "postmaster@mg.myapp.com"
      }
    }
  }
}
```

Keep the password in the gitignored `.env` as `MAILER_SMTP_PASSWORD`. Each key is also an environment variable
(`MAILER_SENDER_ADDRESS`, `MAILER_SMTP_HOST`, `MAILER_SMTP_PORT`, `MAILER_SMTP_SECURE`, `MAILER_SMTP_USER`). An enabled
mailer requires `mailer.senderAddress` to start.

## Usage

`EmailService` of `@appweaver/core` sends the emails through the queue, so a failed send is retried:

```ts
import { EmailService, inject } from '@appweaver/core';

const emailService = inject(EmailService);

await emailService.sendEmail({
  to: 'alice@example.com',
  subject: 'Welcome!',
  text: 'Thanks for signing up.',
  html: '<p>Thanks for <strong>signing up</strong>.</p>'
});

// Rendered from templates/emails/order-shipped.*, with @appweaver/handlebars
await emailService.sendEmailAndWait({
  to: customer.email,
  template: 'emails/order-shipped',
  data: { order },
  locale: customer.language
});
```

`inject(Mailer)` of `@appweaver/common` is the driver itself, sending an email right away with `sendEmail`.

## Documentation

- [Mailer reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/mailer.md) – the emails, the attachments, the sender, `EmailService` and the template emails
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
