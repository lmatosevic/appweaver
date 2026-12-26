<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The Slack driver of the messaging channels of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/slack" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/slack.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/slack.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/slack" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/slack.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/slack.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/slack` is the Slack driver of the messaging module of [Appweaver](https://github.com/lmatosevic/appweaver),
a module enabled by installing it (it requires `@appweaver/messaging`), which provides the `slack` `MessageChannel`
provider on the Slack [Web API](https://docs.slack.dev/apis/web-api/) and
[Events API](https://docs.slack.dev/apis/events-api/):

- the messages of the channels, private channels and direct messages a Slack app is in, and the mentions of it,
  posted by Slack to the webhook of the channel, the signature of every request checked with the signing secret
- the replies of a thread with its `threadId`, the files listed with the message and read on demand
- the messages of the app itself never received, so a bot answering every message does not answer itself
- a message of a retried or doubled event stored once, by its ID `<conversation>:<ts>`
- sending to a channel or a user as the app: a text in the markup of Slack, the reply of a thread, blocks and every
  other argument of `chat.postMessage` by the `providerOptions`, files uploaded by their content
- the history of one conversation read on demand and polled, for an application Slack cannot reach
- the calls made with `fetch`, so they are traced, and queued and retried by `MessagingService`

It is a messaging driver, not a bot framework: slash commands, buttons, modals, Socket Mode and the installation in
other workspaces (OAuth) are the part of [Bolt](https://docs.slack.dev/tools/bolt-js/), which runs beside it with the
same app.

The errors are thrown as the `MessagingError` of the module: `MESSAGING_CHANNEL_UNAVAILABLE` when Slack cannot be
reached, limits the app or refuses its token or a scope, `MESSAGING_SEND_FAILED` for a message it rejects (its error,
i.e. `channel_not_found`, as `details.providerCode`), `MESSAGING_WEBHOOK_INVALID` for a request it did not sign.

## Installation

```sh
npm install @appweaver/messaging @appweaver/slack
```

## Configuration

1. Create an app at <https://api.slack.com/apps> with the bot token scopes `chat:write`, `app_mentions:read`,
   `channels:history`, `groups:history`, `im:history` and `mpim:history`, with `files:read` and `files:write` for the
   files and `im:write` to send a file to a user, and install it to the workspace.
2. Configure a channel of the `messaging.channels` config with the `slack` driver:

   ```json
   {
     "config": {
       "messaging": {
         "channels": {
           "slack": { "driver": "slack" }
         }
       }
     }
   }
   ```

   with the bot token (`xoxb-...`) as `MESSAGING_CHANNELS_SLACK_TOKEN` and the signing secret of the app as
   `MESSAGING_CHANNELS_SLACK_WEBHOOK_SECRET` in the gitignored `.env`.

3. Under **Event Subscriptions** of the app, set the request URL to `https://<your host>/messaging/webhooks/slack`
   (the name of the channel ends it) and subscribe to the bot events `message.channels`, `message.groups`,
   `message.im`, `message.mpim` and `app_mention`.
4. Invite the app to the channels it reads (`/invite @app`).

Set the `address` of the channel to the ID of one conversation (`C0123456789`) to receive only its messages, and to
read its history on demand or by polling (`"receive": "poll"`) where Slack cannot reach the application.

## Usage

The calls are the ones of `MessagingService` and `onMessage` of `@appweaver/messaging`:

```ts
import { inject } from '@appweaver/core';
import { MessagingService, onMessage } from '@appweaver/messaging';

// Answers every mention of the app in the thread of its message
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
      providerOptions: { thread_ts: message.threadId }
    });
  }
);

// A message of the application, with a file
await inject(MessagingService).send({
  channel: 'slack',
  to: '#orders',
  text: 'Order *1042* was paid'
});
await inject(MessagingService).send({
  channel: 'slack',
  to: 'C0123456789',
  text: 'The invoice',
  media: [{ content: pdf, filename: 'invoice.pdf' }]
});
```

A received message has the `kind` `slack`, the ID of its user as `from.address`, the ID of its conversation as
`to[0].address` (what an answer is sent `to`), and the `ts` of its thread as `threadId`. Its text is in the markup of
Slack (`<@U0123456789>` for a mention).

## Documentation

- [Messaging reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/messaging.md) – the channels, the listeners, the stored inbox, the drivers and a custom driver in full
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
