<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The IMAP driver of the received emails of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/imap" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/imap.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/imap.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/imap" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/imap.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/imap.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/imap` is the IMAP driver of the messaging module of [Appweaver](https://github.com/lmatosevic/appweaver),
a module enabled by installing it (it requires `@appweaver/messaging`), which provides the `imap` `MessageChannel`
provider on [ImapFlow](https://imapflow.com):

- the emails of a mailbox (folder) of any IMAP server: Gmail, Microsoft 365, Fastmail, Dovecot
- new emails told at once by IDLE, the connection opened again when it drops, and by polling
- emails parsed by [postal-mime](https://github.com/postalsys/postal-mime): the sender and the recipients, the
  subject, the text and HTML bodies, the headers, the conversation, and whether a program sent it
- the files listed with the message and read on demand
- reading by sender, recipient, subject, text, time and the unseen flag
- marking as seen, moving to another mailbox and deleting, also by itself after an email is stored (`afterReceive`)
- a password or an OAuth2 access token, TLS by default

The errors are thrown as the `MessagingError` of the module: `MESSAGING_CHANNEL_UNAVAILABLE` when the server cannot
be reached or refuses the account, `MESSAGING_REQUEST_FAILED` for a refused command, i.e. a mailbox that does not
exist. POP3 is not supported.

## Installation

```sh
npm install @appweaver/messaging @appweaver/imap
```

or `weaver module add messaging` in a project created with `@appweaver/create`.

## Configuration

A mailbox is a channel of the `messaging.channels` config with the `imap` driver:

```json
{
  "config": {
    "messaging": {
      "channels": {
        "inbox": {
          "driver": "imap",
          "host": "imap.gmail.com",
          "username": "me@gmail.com",
          "mailbox": "INBOX",
          "afterReceive": "seen"
        }
      }
    }
  }
}
```

with the password as `MESSAGING_CHANNELS_INBOX_PASSWORD` in the gitignored `.env`: an app password where the provider
has them. The connection uses TLS on port `993`; set `"secure": false` with `"port": 143` for STARTTLS, and
`"options": { "tlsRejectUnauthorized": false }` only for a test server with a certificate of its own.

For OAuth2 set the `token` of the channel to an access token, or register the function returning a fresh one:

```ts
import { setMessageChannelTokenProvider } from '@appweaver/messaging';

setMessageChannelTokenProvider('inbox', () => tokens.accessToken());
```

## Usage

The calls are the ones of `MessagingService` and `onMessage` of `@appweaver/messaging`:

```ts
import { onMessage } from '@appweaver/messaging';

onMessage(
  {
    name: 'invoices',
    channel: 'inbox',
    filter: { subject: 'invoice', hasAttachments: true }
  },
  async (message) => invoices.store(message)
);
```

The ID of a message (`providerMessageId`) is `<uidValidity>:<uid>` of its mailbox, and `<uidValidity>:<uid>:<mailbox>`
once it was moved to another one (`afterReceive: move:<mailbox>`, which creates the mailbox when it does not exist), so
its files are still read by that ID. `parseEmail(source)` parses a raw
email the same way, for an email of another source.

## Documentation

- [Messaging reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/messaging.md) – the channels, the listeners, the stored inbox, the drivers and a custom driver in full
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
