import { Type } from 'typebox';
import { defineConfig, Duration, Size } from '@appweaver/common';

/** The most characters of the name of a channel, which is stored with every message. */
export const CHANNEL_NAME_MAX_LENGTH = 64;

/** The most characters of the name of a listener, which is stored with every delivery to it. */
export const LISTENER_NAME_MAX_LENGTH = 255;

/** How the handler of a listener is run. */
export const MessageDeliveryMode = {
  auto: 'auto',
  queue: 'queue',
  direct: 'direct'
} as const;

/** How the new messages of a channel reach the application. */
export const MessageReceiveMode = {
  auto: 'auto',
  watch: 'watch',
  poll: 'poll',
  webhook: 'webhook',
  none: 'none'
} as const;

/** Where a channel read for the first time starts. */
export const MessageStartFrom = {
  now: 'now',
  unseen: 'unseen',
  beginning: 'beginning'
} as const;

/** A channel of the `messaging.channels` config: an account messages are received on, read by a driver. */
export const messageChannelSchema = Type.Object({
  /** The driver of the account, i.e. `imap`, `twilio`, `email` or `sms`. Default: the name of the channel. */
  driver: Type.Optional(Type.String()),
  /** The host of the server of the account, i.e. `imap.example.com`. */
  host: Type.Optional(Type.String()),
  /** The port of the server. Default: the one of the driver, i.e. `993`. */
  port: Type.Optional(Type.Integer()),
  /** Connect over TLS. Default: `true`. */
  secure: Type.Optional(Type.Boolean()),
  /** The user of the account, i.e. its email address, or the account SID of Twilio. */
  username: Type.Optional(Type.String()),
  /** The password of the account, an app password where the provider issues them, or the auth token of Twilio. */
  password: Type.Optional(Type.String({ secret: true })),
  /** An access token used instead of the password, i.e. an OAuth2 token of Gmail or Microsoft 365. A token that
   * expires is given by the function of `setMessageChannelTokenProvider` instead. */
  token: Type.Optional(Type.String({ secret: true })),
  /** The secret the provider signs its webhooks with. Default: the one of the driver, i.e. the auth token of
   * Twilio. */
  webhookSecret: Type.Optional(Type.String({ secret: true })),
  /** The address of the account: the phone number receiving the messages of a Twilio channel, the others of the
   * account ignored, and the sender of the messages the channel sends, i.e. `whatsapp:+14155238886`. */
  address: Type.Optional(Type.String()),
  /** The mailbox read. Default: `'INBOX'`. */
  mailbox: Type.Optional(Type.String()),
  /** How the new messages reach the listeners: `auto` (the fastest way of the driver: `watch`, `webhook`, then
   * `poll`), `watch` (a connection kept open, telling of a message at once), `poll` (read every
   * `messaging.pollingInterval`), `webhook` (posted by the provider) or `none` (read on demand only). Default:
   * `'auto'`. */
  receive: Type.Optional(Type.Enum(MessageReceiveMode)),
  /** Where the channel starts the first time it is read: `now` (only the messages arriving from then on), `unseen`
   * (also the ones not marked as seen) or `beginning` (every message of the mailbox). Default: `'now'`, `'beginning'` for the `memory` driver. */
  startFrom: Type.Optional(Type.Enum(MessageStartFrom)),
  /** What is done with a message at its provider once it is stored: `none`, `seen` (marked as seen), `delete`, or
   * `move:<mailbox>` (moved to another mailbox, i.e. `move:Processed`). Default: `'none'`. */
  afterReceive: Type.Optional(Type.String()),
  /** Store the messages sent on the channel as `OutboundMessage` records, with what its provider answered or why it
   * failed, a message overriding it with its `store`. Default: `false`. */
  storeSent: Type.Optional(Type.Boolean()),
  /** How long the stored sent messages of the channel are kept, milliseconds or a duration string, `0` to keep them.
   * Default: `messaging.sentHistory.retention`. */
  sentHistoryRetention: Type.Optional(Duration()),
  /** The most stored sent messages of the channel kept, the oldest deleted first, `0` for any number. Default:
   * `messaging.sentHistory.maxMessages`. */
  sentHistoryMaxMessages: Type.Optional(Type.Integer({ minimum: 0 })),
  /** The timeout of a request, milliseconds or a duration string. Default: `messaging.timeout`. */
  timeout: Type.Optional(Duration()),
  /** The options only the driver knows, i.e. `{ "tlsRejectUnauthorized": false }` of a test mail server, or the
   * `messagingServiceSid` a Twilio channel sends from. */
  options: Type.Optional(Type.Record(Type.String(), Type.Unknown()))
});

export const messagingConfig = defineConfig('messaging', {
  /** The channels by name, i.e. `{ "inbox": { "driver": "imap", "host": "imap.example.com" } }`, each property also
   * a variable (`MESSAGING_CHANNELS_INBOX_PASSWORD`). The name is stored with every message and ends the URL of the
   * webhook of the channel. The `memory` channel is built in, outside of production. Default: `{}`. */
  CHANNELS: Type.Record(Type.String(), messageChannelSchema, { default: {} }),
  /** Receive the messages of the listeners in this instance: the connections of the watched channels and the reads
   * of the polled ones. Off, the instance still handles the messages another one received, reads them on demand and
   * serves the webhooks. Default: `true`. */
  RECEIVE_ENABLED: Type.Boolean({ default: true }),
  /** The jobs of the `messaging` queue (the listeners) and of the `messaging-send` queue (the sent messages) a
   * worker runs at once, each. Default: `4`. */
  QUEUE_CONCURRENCY: Type.Integer({ default: 4, minimum: 1 }),
  /** How often the polled channels are read, the watched ones too in case a connection missed a message, and the
   * messages no handler finished are handed out again, milliseconds or a duration string. Default: `'1m'`. */
  POLLING_INTERVAL: Duration({ default: '1m', minimum: 1000 }),
  /** The most messages a read of a channel takes at once, the rest read right after. Default: `50`. */
  BATCH_SIZE: Type.Integer({ default: 50, minimum: 1 }),
  /** The most characters of the text and of the HTML body stored with a message, the rest cut off. Default:
   * `1000000`. */
  STORED_BODY_MAX_LENGTH: Type.Integer({ default: 1_000_000, minimum: 1 }),
  /** The timeout of a request to the server of a channel, milliseconds or a duration string. Default: `30000`. */
  TIMEOUT: Duration({ default: 30000 }),
  /** The channels the health check of the messaging service checks. Default: `[]`. */
  HEALTH_CHECK_CHANNELS: Type.Array(Type.String(), { default: [] })
});

export const messagingInboxConfig = defineConfig('messaging.inbox', {
  /** Store the received messages as `InboundMessage` records and hand them to the listeners of `onMessage`, with the
   * `@appweaver/data` module. Off, the models get no tables and the messages are only read on demand. Default:
   * `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** How the handler of a listener naming no `delivery` runs: `queue` (a job of the `messaging` queue, on any
   * instance), `direct` (in the instance that received the message, one message of a listener at a time) or `auto`
   * (`queue` with a queue provider, otherwise `direct`). Default: `'auto'`. */
  DELIVERY: Type.Enum(MessageDeliveryMode, { default: 'auto' }),
  /** The attempts of handing a message to a listener, before it is marked as failed. Default: `5`. */
  MAX_ATTEMPTS: Type.Integer({ default: 5, minimum: 1 }),
  /** How long the handled messages are kept, milliseconds or a duration string, `0` to keep them. The ones a
   * listener failed are kept. Default: `'30d'`. */
  RETENTION: Duration({ default: '30d' })
});

export const messagingSentHistoryConfig = defineConfig(
  'messaging.sentHistory',
  {
    /** Give the `OutboundMessage` model its table, with the `@appweaver/data` module, for the channels storing their sent
     * messages (`storeSent`). Off, the model gets no table and no sent message is stored. Default: `false`. */
    ENABLED: Type.Boolean({ default: false }),
    /** How long the stored sent messages are kept, milliseconds or a duration string, `0` to keep them, overridden by
     * the `sentHistoryRetention` of a channel. Default: `'30d'`. */
    RETENTION: Duration({ default: '30d' }),
    /** The most stored sent messages kept of every channel, the oldest deleted first, `0` for any number, overridden
     * by the `sentHistoryMaxMessages` of a channel. Default: `0`. */
    MAX_MESSAGES: Type.Integer({ default: 0, minimum: 0 })
  }
);

export const messagingWebhooksConfig = defineConfig('messaging.webhooks', {
  /** The public URL of the application the providers post to, which they sign their requests for, i.e.
   * `https://api.example.com`. The webhook of a channel is `<publicUrl>/messaging/webhooks/<channel>`. Default: the
   * `app.hostname` config. */
  PUBLIC_URL: Type.Optional(Type.String()),
  /** The maximum size of the body of a webhook, bytes or a size string. Default: `'1MB'`. */
  BODY_MAX_SIZE: Size({ default: '1MB', minimum: 1 })
});
