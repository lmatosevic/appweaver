import { ErrorCode } from '../errors/error-code';
import { MessagingError } from '../errors/module-errors';
import { HealthCheckResult } from '../interfaces';

/** What a channel can do, a method of a missing capability throwing `MESSAGING_CAPABILITY_UNSUPPORTED`. */
export type MessageChannelCapability =
  /** Reading the messages on demand: `list`, `get` and `attachment` */
  | 'fetch'
  /** Reading the messages after a cursor: `pull` */
  | 'poll'
  /** Telling at once that new messages arrived, over a connection it keeps open: `watch` */
  | 'watch'
  /** Receiving the messages its provider posts to the application: `handleWebhook` */
  | 'webhook'
  /** Marking, moving and deleting a message at its provider: `acknowledge` */
  | 'acknowledge'
  /** Sending a message to a recipient: `send` */
  | 'send';

/** The sender or a recipient of a message: an email address, a phone number, the ID of a user of a messenger. */
export type MessageAddress = {
  /** The address, i.e. `jane@example.com` or `+385911234567` */
  address: string;
  /** The display name, when the message carries one */
  name?: string;
};

/** A file of a message, its content read with `attachment`. */
export type MessageAttachment = {
  /** The ID of the file within its message, i.e. the body part of an email or the SID of a media */
  id: string;
  /** The MIME type */
  contentType: string;
  filename?: string;
  /** The size in bytes, when the provider tells it */
  size?: number;
  /** The `Content-ID` of a file shown inside the HTML body of an email */
  contentId?: string;
};

/** A file of a message with its content. */
export type MessageAttachmentContent = MessageAttachment & {
  content: Buffer;
};

/** What only an email carries. */
export type InboundEmailDetails = {
  /** The `Message-ID` header */
  messageId?: string;
  /** The `Message-ID` of the email it answers */
  inReplyTo?: string;
  /** The `Message-ID` of every email of its conversation, the first one first */
  references?: string[];
  cc?: MessageAddress[];
  replyTo?: MessageAddress[];
  /** The headers by their lowercase names, the last value of a repeated one */
  headers?: Record<string, string>;
  /** Sent by a program rather than a person (an auto-reply, a bounce, a mailing list), which is never answered */
  autoSubmitted?: boolean;
  /** The mailbox it was read from, i.e. `INBOX` */
  mailbox?: string;
  /** The flags of the mailbox, i.e. `\Seen` */
  flags?: string[];
};

/** A received message, the same for every channel. Its content is written by its sender, so it is never trusted. */
export type InboundMessage = {
  /** The name of the channel it was received on, a key of `messaging.channels` */
  channel: string;
  /** The kind of message: `email`, `sms`, `whatsapp`, or the one of a custom channel */
  kind: string;
  /** The ID of the message at its provider, unique within its channel */
  providerMessageId: string;
  from: MessageAddress;
  to: MessageAddress[];
  /** When the provider received it */
  receivedAt: Date;
  /** The conversation it belongs to, i.e. the first `Message-ID` of an email thread */
  threadId?: string;
  subject?: string;
  /** The plain text body */
  text?: string;
  /** The HTML body of an email, as its sender wrote it */
  html?: string;
  attachments?: MessageAttachment[];
  email?: InboundEmailDetails;
  /** What else the provider tells about the message */
  providerData?: Record<string, unknown>;
};

/** A file sent with a message: by its URL where the provider fetches it, or by its content. */
export type OutboundMedia = {
  /** The public URL of the file, which a messenger fetches, i.e. the media of an MMS or a WhatsApp message */
  url?: string;
  /** The content, a buffer or its `base64` string, which is how a driver receives it. Sent as an email attachment */
  content?: string | Buffer;
  /** The MIME type */
  contentType?: string;
  filename?: string;
};

/** A message to send, the same for every channel. */
export type OutboundMessage = {
  /** The recipient: an email address, a phone number, the ID of a user of a messenger */
  to: string;
  /** The text of the message */
  text?: string;
  /** The sender. Default: the `address` of the channel, then the one of its driver */
  from?: string;
  /** The subject, on a channel having one, i.e. an email */
  subject?: string;
  /** The HTML body of an email */
  html?: string;
  /** The files of the message */
  media?: OutboundMedia[];
  /** The options only the driver knows, i.e. the approved template of a WhatsApp message (`contentSid` of Twilio) */
  providerOptions?: Record<string, unknown>;
};

/** What the provider answered a sent message with. */
export type MessageSendResult = {
  /** The ID of the message at its provider, when it gives one */
  providerMessageId?: string;
  /** The state the provider accepted it in, i.e. `queued` or `sent` */
  status?: string;
  /** What else the provider tells about the message */
  providerData?: Record<string, unknown>;
};

/** A channel of the `messaging.channels` config, completed with the defaults: an account a driver reads. */
export type MessageChannelConfig = {
  /** The name of the channel */
  name: string;
  /** The name of its driver, i.e. `imap` */
  driver: string;
  /** The timeout of a request, in milliseconds */
  timeout: number;
  /** The options only its driver knows */
  options: Record<string, unknown>;
  host?: string;
  port?: number;
  /** Connect over TLS */
  secure?: boolean;
  username?: string;
  password?: string;
  /** An access token used instead of the password, i.e. of OAuth2 */
  token?: string;
  /** The secret the webhooks of the provider are signed with */
  webhookSecret?: string;
  /** The address of the account: an email address, a phone number, the ID of a page */
  address?: string;
  /** The mailbox read, i.e. `INBOX` */
  mailbox?: string;
  /** The public URL of the webhook of the channel, which a provider signs its requests for */
  webhookUrl?: string;
};

/** What the messages of a channel are read by. */
export type MessageQuery = {
  /** Received at this time or later */
  since?: Date;
  /** Received before this time */
  before?: Date;
  /** Only the ones not marked as seen, on a channel marking them */
  unseen?: boolean;
  /** The address of the sender, or a part of it */
  from?: string;
  /** The address of a recipient, or a part of it */
  to?: string;
  /** A part of the subject */
  subject?: string;
  /** A part of the body */
  text?: string;
  /** The most messages returned. Default: `50` */
  limit?: number;
  /** The `cursor` of the previous page */
  cursor?: string;
};

/** A page of messages, the newest first. */
export type MessagePage = {
  items: InboundMessage[];
  /** The cursor of the next page, missing on the last one */
  cursor?: string;
};

/** Where a channel without a cursor starts reading. */
export type MessageStart = 'now' | 'unseen' | 'beginning';

/** The messages after a cursor, the oldest first. */
export type MessagePull = {
  messages: InboundMessage[];
  /** The cursor after the last message read, the same one when nothing is new */
  cursor: string;
  /** More messages wait after the cursor */
  more?: boolean;
};

/** What is done with a message at its provider. */
export type MessageAcknowledgement = {
  /** Mark it as seen, or as not seen */
  seen?: boolean;
  /** Move it to another mailbox */
  moveTo?: string;
  /** Delete it */
  delete?: boolean;
};

/** A request a provider sent to the webhook of a channel. */
export type MessageWebhookRequest = {
  method: string;
  /** The public URL of the request, with its query */
  url: string;
  /** The headers by their lowercase names */
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, string | undefined>;
  /** The body as it was received, a signature being computed over its bytes */
  body: Buffer;
};

/** The messages of a webhook request, and what the provider is answered. */
export type MessageWebhookResult = {
  messages: InboundMessage[];
  /** The response, `200` without a body when missing */
  response?: {
    status?: number;
    headers?: Record<string, string>;
    body?: string;
  };
};

/** The class of a channel driver, created once per channel using it. */
export type MessageChannelClass = new (
  config: MessageChannelConfig
) => MessageChannel;

/**
 * The driver of the channels of one kind of account, provided by a module as a `MessageChannel` provider named by the
 * driver name, i.e. `imap` of `@appweaver/imap`, or registered with `registerMessageChannel` of `@appweaver/messaging`.
 * A driver implements the methods of its `capabilities`, the others throwing `MESSAGING_CAPABILITY_UNSUPPORTED`, and
 * throws only a `MessagingError`: `MESSAGING_CHANNEL_UNAVAILABLE` when its provider cannot be reached or refuses the
 * account, `MESSAGING_REQUEST_FAILED` for any other failure, `MESSAGING_WEBHOOK_INVALID` for a webhook request that is
 * not of its provider, `MESSAGING_SEND_FAILED` for a message its provider rejects. It never puts a password, a token
 * or the body of a message into an error message.
 */
export abstract class MessageChannel {
  /** What the driver can do. */
  abstract readonly capabilities: readonly MessageChannelCapability[];

  constructor(public readonly config: MessageChannelConfig) {}

  /** Checks that the provider is reachable with the account of the channel. */
  abstract checkHealth(): Promise<HealthCheckResult>;

  /** Tells whether the driver has a capability. */
  public supports(capability: MessageChannelCapability): boolean {
    return this.capabilities.includes(capability);
  }

  /** Reads the messages matching a query, the newest first (`fetch`). */
  public async list(_query: MessageQuery): Promise<MessagePage> {
    return this.unsupported('fetch');
  }

  /** Reads a message by its `providerMessageId`, `null` for one the provider no longer has (`fetch`). */
  public async get(_id: string): Promise<InboundMessage | null> {
    return this.unsupported('fetch');
  }

  /** Reads the content of a file of a message, `null` for one the provider no longer has (`fetch`). */
  public async attachment(
    _id: string,
    _attachmentId: string
  ): Promise<MessageAttachmentContent | null> {
    return this.unsupported('fetch');
  }

  /**
   * Reads the messages after a cursor, the oldest first, with the cursor after them (`poll`). Without a cursor it
   * starts where `start` tells: `now` returns no message and the cursor of the newest one.
   *
   * @param {string | undefined} _cursor - The cursor of the previous pull, `undefined` the first time.
   * @param {Object} _options - The most messages to read, and where a channel without a cursor starts.
   */
  public async pull(
    _cursor: string | undefined,
    _options: { limit: number; start: MessageStart }
  ): Promise<MessagePull> {
    return this.unsupported('poll');
  }

  /**
   * Keeps a connection telling that new messages arrived, which are then read with `pull` (`watch`). The driver
   * connects again by itself, and calls `onChange` after it did, since messages may have arrived meanwhile.
   *
   * @param {Function} _onChange - Called when the messages of the channel changed.
   * @return {Promise<Function>} Closes the connection.
   */
  public async watch(_onChange: () => void): Promise<() => Promise<void>> {
    return this.unsupported('watch');
  }

  /**
   * Checks a request of the webhook of the channel and returns its messages (`webhook`).
   *
   * @throws {MessagingError} `MESSAGING_WEBHOOK_INVALID` for a request with an invalid signature or body.
   */
  public async handleWebhook(
    _request: MessageWebhookRequest
  ): Promise<MessageWebhookResult> {
    return this.unsupported('webhook');
  }

  /**
   * Marks, moves or deletes messages at their provider, in as few calls as it takes (`acknowledge`).
   *
   * @return {Promise<Record<string, string> | void>} The new `providerMessageId` of the messages a move gave another
   * one, by their previous ID, for a provider whose IDs name where a message is, i.e. the mailbox of an email.
   */
  public async acknowledge(
    _ids: string[],
    _acknowledgement: MessageAcknowledgement
  ): Promise<Record<string, string> | void> {
    return this.unsupported('acknowledge');
  }

  /**
   * Checks a message before it is sent, without a call of the provider: a driver overrides it for what its channel
   * cannot carry, so such a message fails its caller rather than a job of the queue.
   *
   * @throws {MessagingError} `MESSAGING_MESSAGE_INVALID` for a message the channel can never send.
   */
  public validate(_message: OutboundMessage): void {}

  /**
   * Sends a message to a recipient, from the `address` of the channel unless the message names a sender (`send`).
   *
   * @throws {MessagingError} `MESSAGING_MESSAGE_INVALID` for a message the channel cannot carry, i.e. one without a
   * text, `MESSAGING_SEND_FAILED` when the provider rejects it, i.e. an unknown recipient.
   */
  public async send(_message: OutboundMessage): Promise<MessageSendResult> {
    return this.unsupported('send');
  }

  /** Closes the connections of the driver, when the application stops. */
  public async close(): Promise<void> {}

  /** Creates the error of a message the channel cannot carry, with what is wrong as its `reason`. */
  protected invalid(reason: string, text: string): MessagingError {
    return new MessagingError(
      ErrorCode.MessagingMessageInvalid,
      `Invalid message of the messaging channel '${this.config.name}': ${text}`,
      { channel: this.config.name, reason }
    );
  }

  /** Throws the error of a capability the driver lacks, a call of it rejecting with it. */
  protected unsupported(capability: MessageChannelCapability): never {
    throw new MessagingError(
      ErrorCode.MessagingCapabilityUnsupported,
      `The messaging channel '${this.config.name}' of the driver '${this.config.driver}' does not support '${capability}'`,
      { channel: this.config.name, capability }
    );
  }
}
